// What the Alerts page and the Overview's open-alerts tile say (SATL-185), built from the incident
// log and the two alert tasks' run status. The builder is pure so the known-answer tests drive it
// with hand-built input; `createAlerts` does the reads behind the shared coalescing cache.

import type {
  AlertEvent,
  AlertIncident,
  AlertRule,
  AlertsResponse,
  CatenaryChannel,
  PostState,
  Reading,
} from "@satlink/shared";

import type { CollectorStatus, CollectorStatusSource } from "../collector/status.js";
import type { Env } from "../env.js";
import { coalesced } from "../lib/coalesced.js";
import { gateFor } from "../overview/gate.js";
import { clock } from "../store/types.js";
import { DOWN_AFTER, UP_AFTER, WATCHED } from "./judge.js";
import type { EventLog, Incident, LoggedEvent } from "./store.js";
import type { AlertStore } from "./store.js";
import { EVALUATE_TASK, POST_TASK, RETRY_WINDOW_MS } from "./task.js";

export type AlertsSource = () => Promise<AlertsResponse>;

/** How many incidents the page lists; one more is read to know whether there are older ones. */
export const INCIDENTS_SHOWN = 30;
export const ALERTS_CACHE_TTL_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;

export type AlertsEnv = Pick<
  Env,
  "CATENARY_URL" | "SATLINK_CATENARY_BOT_TOKEN" | "CATENARY_ALERT_HANDLE"
>;

/** Neither the URL, the token nor the handle ever reaches the response; only whether all three are set. */
export function catenaryConfigured(env: AlertsEnv): boolean {
  return Boolean(env.CATENARY_URL && env.SATLINK_CATENARY_BOT_TOKEN && env.CATENARY_ALERT_HANDLE);
}

/**
 * A task's run as a reading. A value only when its latest run succeeded and a run has finished
 * within twice its interval: a task that has stopped says so, it does not keep its last answer.
 */
function taskReading<T>(
  statuses: ReadonlyMap<string, CollectorStatus>,
  name: string,
  value: () => T,
): Reading<T> {
  const gate = gateFor(statuses, name);
  if (!gate.open) return gate.reading;
  const asOf = gate.lastRunAt;
  if (gate.collectorStale) {
    return { kind: "unavailable", source: name, reason: "collector_stale", asOf, stale: true };
  }
  return {
    kind: "value",
    source: name,
    asOf: asOf ?? new Date(0).toISOString(),
    stale: false,
    value: value(),
  };
}

function postState(e: LoggedEvent): PostState {
  if (e.postedAt) return { kind: "posted", at: e.postedAt.toISOString() };
  if (e.gaveUpAt) return { kind: "gave_up", at: e.gaveUpAt.toISOString() };
  return {
    kind: "owed",
    failures: e.failures,
    lastFailedAt: e.lastFailedAt?.toISOString() ?? null,
  };
}

/** The rules in force, from the evaluator's own constants so the page cannot drift from them. */
export function rulesInForce(): AlertRule[] {
  return [
    {
      severity: "err",
      when:
        `One of the ${WATCHED.length} watched services fails ${DOWN_AFTER} checks in a row ` +
        "(its health probe, its reachability check, its container healthcheck or its container's run state).",
      goesTo: "Catenary, as a direct message from the satlink bot",
      how:
        `Posted once when it opens and once after ${UP_AFTER} good checks in a row. A failed post is ` +
        `retried with the same message id for ${RETRY_WINDOW_MS / 3_600_000} hours. Nothing pages.`,
    },
  ];
}

export interface AlertsInput {
  now: Date;
  statuses: ReadonlyMap<string, CollectorStatus>;
  configured: boolean;
  /** Open ones first; may hold one more than `INCIDENTS_SHOWN`. */
  incidents: readonly Incident[];
  log: EventLog;
  lastPostOk: Date | null;
  /** Events not yet delivered, from the store. */
  owed: number;
  /** Every unresolved outage, not only those listed. Warnings are not outages and are not counted. */
  open: number;
}

export function buildAlerts(i: AlertsInput): AlertsResponse {
  const shown = i.incidents.slice(0, INCIDENTS_SHOWN);
  const byIncident = new Map<string, AlertEvent[]>();
  for (const e of i.log) {
    const list = byIncident.get(e.incidentId) ?? [];
    list.push({ kind: e.kind, at: e.ts.toISOString(), text: e.text, post: postState(e) });
    byIncident.set(e.incidentId, list);
  }
  const incidents: AlertIncident[] = shown.map((x) => ({
    id: x.id,
    subject: x.subject,
    signal: x.signal,
    state: x.resolvedAt === null ? "open" : "resolved",
    openedAt: x.openedAt.toISOString(),
    resolvedAt: x.resolvedAt?.toISOString() ?? null,
    events: byIncident.get(x.id) ?? [],
  }));

  const catenary: CatenaryChannel = i.configured
    ? {
        kind: "configured",
        lastPostOkAt: i.lastPostOk?.toISOString() ?? null,
        poster: taskReading(i.statuses, POST_TASK, () => ({ owed: i.owed })),
      }
    : { kind: "not_configured" };

  return {
    generatedAt: i.now.toISOString(),
    // The open count comes from the incident table, which the evaluator keeps: it is only said
    // while the evaluator is running, because a stopped one leaves open incidents it cannot close.
    evaluator: taskReading(i.statuses, EVALUATE_TASK, () => ({ open: i.open })),
    channels: {
      catenary,
      directPush: {
        kind: "not_wired",
        ticket: "SATL-9",
        note: "Nothing reaches a phone except through Catenary.",
      },
      offBoxHeartbeat: {
        kind: "not_wired",
        ticket: "SATL-11",
        note: "Nothing outside this server notices when it goes quiet.",
      },
      switchyardFiling: {
        kind: "not_wired",
        ticket: "SATL-9",
        note: "Incidents do not file tickets.",
      },
    },
    rules: rulesInForce(),
    incidents,
    moreIncidents: i.incidents.length > INCIDENTS_SHOWN,
  };
}

export interface AlertsDeps {
  store: AlertStore;
  collectors: Pick<CollectorStatusSource, "list">;
  env: AlertsEnv;
  cacheTtlMs?: number;
}

/** Behind the `/api` gate and the shared cache; a failed build is never cached. */
export function createAlerts(deps: AlertsDeps): AlertsSource {
  const cached = coalesced<AlertsResponse>({
    ttlMs: deps.cacheTtlMs ?? ALERTS_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: 1,
    build: async () => {
      const now = clock.now();
      const [list, incidents, lastPostOk, owed, open] = await Promise.all([
        deps.collectors.list(),
        deps.store.recentIncidents(INCIDENTS_SHOWN + 1),
        deps.store.lastPostOk(),
        deps.store.owedPosts(),
        deps.store.openIncidentGroups(),
      ]);
      const log = await deps.store.eventLog(incidents.slice(0, INCIDENTS_SHOWN).map((x) => x.id));
      return buildAlerts({
        now,
        statuses: new Map(list.map((c) => [c.name, c])),
        configured: catenaryConfigured(deps.env),
        incidents,
        log,
        lastPostOk,
        owed: owed.length,
        open: open.outages.length,
      });
    },
  });
  return () => cached("alerts");
}
