// What the Alerts page and the Overview's open-alerts tile say (SATL-185), built from the incident
// log and the two alert tasks' run status. The builder is pure so the known-answer tests drive it
// with hand-built input; `createAlerts` does the reads behind the shared coalescing cache.

import { FEATURE_STATE_CODES } from "@satlink/shared";
import type {
  AlertEvent,
  AlertIncident,
  AlertRule,
  AlertWarning,
  WarningReading,
  WatchedFeature,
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
import {
  FEATURES,
  featureMetricOf,
  featureSubject,
  readProblems,
  warningParts,
  type FeatureEntry,
} from "./features.js";
import {
  DOWN_AFTER,
  RESTART_K,
  RESTART_Q_MS,
  RESTART_W_MS,
  UP_AFTER,
  WATCHED,
  type JudgedSample,
} from "./judge.js";
import type { EventLog, Incident, LoggedEvent, OutageSpanRow } from "./store.js";
import type { AlertStore } from "./store.js";
import { EVALUATE_TASK, POST_TASK, RETRY_WINDOW_MS } from "./task.js";

export type AlertsSource = () => Promise<AlertsResponse>;

/** How many incidents the page lists; one more is read to know whether there are older ones. */
export const INCIDENTS_SHOWN = 30;
/** The last-7-days window of the summary strip, and how many spans it lists before saying "at least". */
export const WEEK_MS = 7 * 86_400_000;
export const WEEK_SPANS_SHOWN = 500;
export const ALERTS_CACHE_TTL_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;
/** A feature sample is written every minute: one older than this no longer confirms anything. */
export const WARNING_STALE_MS = 5 * 60_000;

export type AlertsEnv = Pick<
  Env,
  "CATENARY_URL" | "SATLINK_CATENARY_BOT_TOKEN" | "CATENARY_ALERT_HANDLE" | "CATENARY_PUBLIC_URL"
>;

/**
 * Neither the URL, the token nor the handle ever reaches the response; only whether all three are set.
 * The one thing that does is `threadUrl`, built from the public origin (SATL-221).
 */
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

/**
 * The one link the response carries toward Catenary (SATL-221): the public origin plus the thread's
 * hash route, built here so the response holds a ready-made URL and never the conversation id, the
 * handle, the token or the internal address on their own. Null when either half is missing.
 */
export function threadUrl(
  publicUrl: string | undefined,
  conversationId: string | null,
): string | null {
  if (!publicUrl || !conversationId) return null;
  return `${publicUrl}/#/c/${encodeURIComponent(conversationId)}`;
}

function postState(e: LoggedEvent, publicUrl: string | undefined): PostState {
  if (e.postedAt) {
    return {
      kind: "posted",
      at: e.postedAt.toISOString(),
      threadUrl: threadUrl(publicUrl, e.conversationId),
    };
  }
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
        "(its health probe, its reachability check, its container healthcheck or its container's run state), " +
        `or its container restarts ${RESTART_K} separate times within ${RESTART_W_MS / 60_000} minutes (its restart count).`,
      goesTo: "Catenary, as a direct message from the satlink bot",
      how:
        `Posted once when it opens and once after ${UP_AFTER} good checks in a row; an outage that a restart loop held open ` +
        `closes after ${RESTART_Q_MS / 60_000} minutes without a restart. A failed post is ` +
        `retried with the same message id for ${RETRY_WINDOW_MS / 3_600_000} hours. Nothing pages.`,
    },
    {
      severity: "warn",
      when:
        "A service is up, but an optional feature it reports on (today Switchyard's Drydock) says " +
        `it is misconfigured on ${DOWN_AFTER} checks in a row. The service stays healthy everywhere else.`,
      goesTo: "Catenary, as a direct message from the satlink bot",
      how:
        `Posted once as a warning and once after ${UP_AFTER} good readings in a row. Kept apart from ` +
        "outages and not counted as an open alert. A service that stops saying neither opens nor clears it.",
    },
  ];
}

export interface AlertsInput {
  now: Date;
  statuses: ReadonlyMap<string, CollectorStatus>;
  configured: boolean;
  /** `CATENARY_PUBLIC_URL`: the origin a browser reaches Catenary at, or unset. */
  catenaryPublicUrl?: string | undefined;
  /** Open ones first; may hold one more than `INCIDENTS_SHOWN`. */
  incidents: readonly Incident[];
  log: EventLog;
  lastPostOk: Date | null;
  /** Events not yet delivered, from the store. */
  owed: number;
  /** Every unresolved outage, not only those listed. Warnings are not outages and are not counted. */
  open: number;
  /** Outages open at any time in the last 7 days, newest first; may hold one more than `WEEK_SPANS_SHOWN`. */
  week: readonly OutageSpanRow[];
  warnings: {
    /** Open ones first; may hold one more than `WARNINGS_SHOWN`. */
    incidents: readonly Incident[];
    /** Each listed feature with its newest stored sample, if any. */
    watched: readonly { entry: FeatureEntry; newest: JudgedSample | null }[];
  };
}

export const WARNINGS_SHOWN = 10;

const stateOfCode = (value: number): "warn" | "ok" | null =>
  value === FEATURE_STATE_CODES.warn ? "warn" : value === FEATURE_STATE_CODES.ok ? "ok" : null;

/**
 * What the newest sample says. A code this build does not know is `no_reading`, not a guess, and so
 * is no sample at all: the detected event's own text is what remains.
 */
function warningReading(
  entry: FeatureEntry | undefined,
  newest: JudgedSample | null | undefined,
  now: Date,
): WarningReading {
  const state = newest ? stateOfCode(newest.value) : null;
  if (!entry || !newest || state === null) return { kind: "no_reading" };
  const { problems, more } =
    state === "warn" ? readProblems(newest.labels, entry) : { problems: [], more: 0 };
  return {
    kind: "reading",
    asOf: newest.ts.toISOString(),
    stale: now.getTime() - newest.ts.getTime() > WARNING_STALE_MS,
    state,
    problems,
    more,
  };
}

export function buildAlerts(i: AlertsInput): AlertsResponse {
  const shown = i.incidents.slice(0, INCIDENTS_SHOWN);
  const byIncident = new Map<string, AlertEvent[]>();
  // A `resolved` event of a retired watch: the store says so, so no message is parsed here.
  const retiredIds = new Set(i.log.filter((e) => e.retired).map((e) => e.incidentId));
  for (const e of i.log) {
    const list = byIncident.get(e.incidentId) ?? [];
    list.push({
      kind: e.kind,
      at: e.ts.toISOString(),
      text: e.text,
      post: postState(e, i.catenaryPublicUrl),
    });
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

  const newestOf = new Map(i.warnings.watched.map((w) => [featureSubject(w.entry), w]));
  const shownWarnings = i.warnings.incidents.slice(0, WARNINGS_SHOWN);
  const warnings: AlertWarning[] = shownWarnings.map((x) => {
    const w = newestOf.get(x.subject);
    const events = byIncident.get(x.id) ?? [];
    const open = x.resolvedAt === null;
    return {
      id: x.id,
      ...warningParts(x.subject, x.signal),
      state: open ? "open" : "resolved",
      openedAt: x.openedAt.toISOString(),
      resolvedAt: x.resolvedAt?.toISOString() ?? null,
      ending: open ? null : retiredIds.has(x.id) ? "retired" : "fixed",
      reading: open ? warningReading(w?.entry, w?.newest, i.now) : null,
      events,
    };
  });
  const watched: WatchedFeature[] = i.warnings.watched.map(({ entry, newest }) => {
    const state = newest ? stateOfCode(newest.value) : null;
    return {
      service: entry.service,
      feature: entry.feature,
      last:
        newest && state
          ? {
              kind: "reported",
              asOf: newest.ts.toISOString(),
              stale: i.now.getTime() - newest.ts.getTime() > WARNING_STALE_MS,
              state,
            }
          : { kind: "never_reported" },
    };
  });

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
    summary: {
      watched: WATCHED.length,
      recoveryChecks: UP_AFTER,
      week: {
        since: new Date(i.now.getTime() - WEEK_MS).toISOString(),
        spans: i.week.slice(0, WEEK_SPANS_SHOWN).map((s) => ({
          openedAt: s.openedAt.toISOString(),
          resolvedAt: s.resolvedAt?.toISOString() ?? null,
        })),
        truncated: i.week.length > WEEK_SPANS_SHOWN,
      },
    },
    warnings: {
      incidents: warnings,
      more: i.warnings.incidents.length > WARNINGS_SHOWN,
      watched,
    },
  };
}

export interface AlertsDeps {
  store: AlertStore;
  collectors: Pick<CollectorStatusSource, "list">;
  env: AlertsEnv;
  cacheTtlMs?: number;
  /** The watched features; the checked-in list unless a test supplies its own. */
  features?: readonly FeatureEntry[];
}

/** Behind the `/api` gate and the shared cache; a failed build is never cached. */
export function createAlerts(deps: AlertsDeps): AlertsSource {
  const cached = coalesced<AlertsResponse>({
    ttlMs: deps.cacheTtlMs ?? ALERTS_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: 1,
    build: async () => {
      const now = clock.now();
      const features = deps.features ?? FEATURES;
      const [list, incidents, warnings, newest, lastPostOk, owed, open, week] = await Promise.all([
        deps.collectors.list(),
        deps.store.recentIncidents(INCIDENTS_SHOWN + 1),
        deps.store.recentIncidents(WARNINGS_SHOWN + 1, "warnings"),
        // A listed feature's newest sample, so one that never reports is visible.
        Promise.all(
          features.map(async (entry) => ({
            entry,
            newest:
              (await deps.store.newestSamples(entry.service, featureMetricOf(entry), 1))[0] ?? null,
          })),
        ),
        deps.store.lastPostOk(),
        deps.store.owedPosts(),
        deps.store.openIncidentGroups(),
        deps.store.outageSpansSince(new Date(now.getTime() - WEEK_MS), WEEK_SPANS_SHOWN + 1),
      ]);
      const log = await deps.store.eventLog([
        ...incidents.slice(0, INCIDENTS_SHOWN).map((x) => x.id),
        ...warnings.slice(0, WARNINGS_SHOWN).map((x) => x.id),
      ]);
      return buildAlerts({
        now,
        statuses: new Map(list.map((c) => [c.name, c])),
        configured: catenaryConfigured(deps.env),
        catenaryPublicUrl: deps.env.CATENARY_PUBLIC_URL,
        incidents,
        log,
        lastPostOk,
        owed: owed.length,
        open: open.outages.length,
        week,
        warnings: { incidents: warnings, watched: newest },
      });
    },
  });
  return () => cached("alerts");
}
