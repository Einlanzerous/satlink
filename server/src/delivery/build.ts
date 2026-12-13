import {
  ATTENTION_STATES,
  DELIVERY_DEV_ENV,
  DELIVERY_PROD_ENV,
  DELIVERY_STATE_CODES,
  isAttentionState,
  type DeliveryAttention,
  type DeliveryBoard,
  type DeliveryDeploy,
  type DeliveryDrift,
  type DeliveryEnvCell,
  type DeliveryResponse,
  type DeliveryRow,
  type DeliveryState,
  type LongestWait,
} from "@satlink/shared";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import type { CollectorStatus } from "../collector/status.js";
import { COLLECTOR, gateFor, noSamples, provenance, type Gate } from "../overview/gate.js";
import { unrecognised } from "../overview/readings.js";
import type { DeliveryRun, StateRun } from "./read.js";

const STATE_BY_CODE = new Map<number, DeliveryState>(
  Object.entries(DELIVERY_STATE_CODES).map(([state, code]) => [code, state as DeliveryState]),
);

export function ledgerGate(
  statuses: ReadonlyMap<string, CollectorStatus>,
  run: DeliveryRun | null,
): Gate {
  return gateFor(statuses, COLLECTOR.ledger, run?.ts ?? null);
}

/** The pairs of the run that "Needs attention" lists, so the store can date each one. */
export function attentionPairs(run: DeliveryRun): Array<{ subject: string; code: number }> {
  return run.rows
    .filter((r) => {
      const state = r.metric === LEDGER_METRIC.state ? STATE_BY_CODE.get(r.value) : undefined;
      return state !== undefined && isAttentionState(state);
    })
    .map((r) => ({ subject: r.subject, code: r.value }));
}

interface ServiceSamples {
  cells: Map<string, { state: DeliveryState; version: string | null; subject: string }>;
  releases?: number;
  aheadSinceS?: number;
  deployS?: number;
}

/** The run grouped by service, or null when it holds a state code this build does not know. */
function group(run: DeliveryRun): Map<string, ServiceSamples> | null {
  const services = new Map<string, ServiceSamples>();
  const of = (name: string) => {
    let s = services.get(name);
    if (!s) services.set(name, (s = { cells: new Map() }));
    return s;
  };
  for (const r of run.rows) {
    // The ledger-wide counts carry no service.
    if (r.metric === LEDGER_METRIC.services || r.metric === LEDGER_METRIC.devAhead) continue;
    const service = typeof r.labels?.service === "string" ? r.labels.service : null;
    if (service === null) return null;
    if (r.metric === LEDGER_METRIC.state) {
      const state = STATE_BY_CODE.get(r.value);
      const env = r.labels?.env;
      if (!state || typeof env !== "string") return null;
      of(service).cells.set(env, {
        state,
        version: typeof r.labels?.version === "string" ? r.labels.version : null,
        subject: r.subject,
      });
    } else if (r.metric === LEDGER_METRIC.releasesAhead) of(service).releases = r.value;
    else if (r.metric === LEDGER_METRIC.aheadSinceTs) of(service).aheadSinceS = r.value;
    else if (r.metric === LEDGER_METRIC.lastReportedDeployTs) of(service).deployS = r.value;
  }
  return services;
}

const isoOfS = (s: number) => new Date(s * 1000).toISOString();

function driftOf(s: ServiceSamples): DeliveryDrift {
  if (s.releases === undefined) return { kind: "not_comparable" };
  if (s.releases <= 0) return { kind: "in_step" };
  return {
    kind: "ahead",
    releases: s.releases,
    since: s.aheadSinceS === undefined ? null : isoOfS(s.aheadSinceS),
  };
}

function deployOf(s: ServiceSamples, now: Date): DeliveryDeploy {
  if (s.deployS === undefined) return { kind: "none" };
  const at = isoOfS(s.deployS);
  return s.deployS * 1000 > now.getTime() ? { kind: "future", at } : { kind: "reported", at };
}

const rankOf = (row: DeliveryRow, s: ServiceSamples): number => {
  const states = [...s.cells.values()].map((c) => c.state);
  const worst = ATTENTION_STATES.findIndex((a) => states.includes(a));
  if (worst !== -1) return worst;
  return ATTENTION_STATES.length + (row.drift.kind === "ahead" ? 0 : 1);
};

/** A dated wait first, oldest first; an undated one after every dated one. */
const waitOf = (row: DeliveryRow): number =>
  row.drift.kind === "ahead" && row.drift.since !== null
    ? Date.parse(row.drift.since)
    : Number.MAX_SAFE_INTEGER;

function boardOf(
  services: Map<string, ServiceSamples>,
  runs: ReadonlyMap<string, StateRun>,
  runTs: Date,
  now: Date,
): DeliveryBoard {
  const attention: DeliveryAttention[] = [];
  const ranked: Array<{ row: DeliveryRow; rank: number }> = [];
  let comparable = 0;
  let ahead = 0;
  let undatedAhead = 0;
  let longestWait: LongestWait | null = null;

  for (const [service, s] of services) {
    const cellOf = (env: string): DeliveryEnvCell => {
      const c = s.cells.get(env);
      return c ? { kind: "state", state: c.state, version: c.version } : { kind: "no_record" };
    };
    const row: DeliveryRow = {
      service,
      prod: cellOf(DELIVERY_PROD_ENV),
      dev: cellOf(DELIVERY_DEV_ENV),
      drift: driftOf(s),
      lastDeploy: deployOf(s, now),
    };
    ranked.push({ row, rank: rankOf(row, s) });

    if (row.drift.kind !== "not_comparable") comparable += 1;
    if (row.drift.kind === "ahead") {
      ahead += 1;
      const since = row.drift.since;
      if (since === null) undatedAhead += 1;
      else if (longestWait === null || Date.parse(since) < Date.parse(longestWait.since)) {
        const dev = s.cells.get(DELIVERY_DEV_ENV);
        longestWait = { service, devVersion: dev?.version ?? null, since };
      }
    }

    for (const [env, c] of s.cells) {
      if (!isAttentionState(c.state)) continue;
      const run = runs.get(c.subject);
      attention.push({
        service,
        env,
        state: c.state,
        version: c.version,
        // No history row means only this run is known: at least since then.
        since: run
          ? { at: run.at.toISOString(), exact: run.exact }
          : { at: runTs.toISOString(), exact: false },
      });
    }
  }

  attention.sort(
    (a, b) =>
      ATTENTION_STATES.indexOf(a.state) - ATTENTION_STATES.indexOf(b.state) ||
      Date.parse(a.since.at) - Date.parse(b.since.at) ||
      a.service.localeCompare(b.service) ||
      a.env.localeCompare(b.env),
  );
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      waitOf(a.row) - waitOf(b.row) ||
      a.row.service.localeCompare(b.row.service),
  );

  return {
    services: services.size,
    comparable,
    ahead,
    longestWait,
    undatedAhead,
    attention,
    rows: ranked.map((r) => r.row),
  };
}

/** Pure: the gate, the newest run, the dated states and a clock in, the response out. */
export function buildDelivery(
  gate: Gate,
  run: DeliveryRun | null,
  runs: ReadonlyMap<string, StateRun>,
  now: Date,
): DeliveryResponse {
  const generatedAt = now.toISOString();
  if (!gate.open) return { generatedAt, board: gate.reading };
  if (!run) return { generatedAt, board: noSamples(gate) };
  const services = group(run);
  // A newer collector's code, or a ledger with no environment keyed as prod: neither is drawn as a
  // board of dashes that reads like a quiet estate.
  const hasProd =
    services !== null && [...services.values()].some((s) => s.cells.has(DELIVERY_PROD_ENV));
  if (services === null || !hasProd) return { generatedAt, board: unrecognised(gate) };
  return {
    generatedAt,
    board: {
      kind: "value",
      ...provenance(gate, run.ts, now),
      value: boardOf(services, runs, run.ts, now),
    },
  };
}
