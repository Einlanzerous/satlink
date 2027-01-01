// The response of `GET /api/alerts` (SATL-185), shared by the server that builds it and the Alerts
// board that draws it. Docs: docs/api.md.
//
// The Overview's rule holds: what is not known is a named kind, never a 0 and never a blank that
// reads as fine. Nothing here carries the Catenary handle, the token, the internal address, a
// message id or a bare conversation id. The one exception is `PostState.threadUrl` (SATL-221): a
// finished link to the thread, at the public origin, on a posted event only. The Alerts page is
// behind Access, and Catenary authenticates every request itself, so the URL opens nothing for
// anyone who is not signed in to Catenary as a member of that conversation.

import type { NotWired, Reading } from "./overview";

/** Whether a post reached Catenary. A post is the message about one incident event. */
export type PostState =
  /** `threadUrl`: where the direct thread opens in a browser, or null when no public origin is set or the post predates the id being kept. Catenary has no link to one message, so it opens the thread. */
  | { kind: "posted"; at: string; threadUrl: string | null }
  /** Not delivered yet: `failures` attempts failed so far (0 before the first try or while unconfigured). */
  | { kind: "owed"; failures: number; lastFailedAt: string | null }
  /** Retried for the full window and dropped: it will never be sent. */
  | { kind: "gave_up"; at: string };

/** One thing that happened to an incident, and what became of its message. */
export interface AlertEvent {
  kind: "detected" | "resolved";
  at: string;
  /** The message Satlink posted (or owes): a service name, a fixed failure class and times. */
  text: string;
  post: PostState;
}

export interface AlertIncident {
  id: string;
  subject: string;
  /**
   * The reading that opened it, as stored. A string and not a union: a newer server may name a
   * signal this build does not know, which the board says in words.
   */
  signal: string;
  state: "open" | "resolved";
  openedAt: string;
  resolvedAt: string | null;
  /** Oldest first. */
  events: AlertEvent[];
}

/** The one channel that carries messages today. */
export type CatenaryChannel =
  /** Incidents are recorded and nothing is sent. */
  | { kind: "not_configured" }
  | {
      kind: "configured";
      /** The newest successful post, or null when none ever got through. */
      lastPostOkAt: string | null;
      /** The poster task's run: `owed` is the events not yet delivered. */
      poster: Reading<{ owed: number }>;
    };

export interface AlertRule {
  severity: "err" | "warn";
  /** Fixed text built from the same constants the evaluator uses. */
  when: string;
  goesTo: string;
  how: string;
}

/** One problem a service's optional feature reported, as the probe's filter let it through. */
export interface FeatureProblem {
  /** A setting name (`DRYDOCK_BASE_URL`), never a value. */
  setting: string;
  problem: "missing" | "malformed" | "unreachable" | "token_refused";
}

/**
 * What the newest stored sample of a watched feature says. `no_reading` is not "fine": the open
 * warning's samples have aged out of the store (or it has none), so the problems on the incident's own
 * `detected` event are all that is known.
 */
export type WarningReading =
  | {
      kind: "reading";
      /** When the sample was taken. */
      asOf: string;
      /** Older than the stale limit: the warning is drawn as not currently confirmed. */
      stale: boolean;
      state: "warn" | "ok";
      /** Only when `state` is `warn`; `more` counts those dropped, capped or repeated. */
      problems: FeatureProblem[];
      more: number;
    }
  | { kind: "no_reading" };

/** A warning: a service that is up, with one optional feature reporting a problem. Never an outage. */
export interface AlertWarning {
  id: string;
  /** The service. */
  service: string;
  /** The feature (`drydock`). */
  feature: string;
  state: "open" | "resolved";
  openedAt: string;
  resolvedAt: string | null;
  /**
   * How a resolved warning ended: `fixed` (the service said so for 2 checks) or `retired` (the watch
   * was removed and nothing confirmed a fix). Null while open.
   */
  ending: "fixed" | "retired" | null;
  /** Only while open. */
  reading: WarningReading | null;
  /** Oldest first, as for an outage: the detected event carries the problems at the time. */
  events: AlertEvent[];
}

/** One entry of the watched-feature list and what it last said, so a dead watch is visible. */
export interface WatchedFeature {
  service: string;
  feature: string;
  last:
    | { kind: "reported"; asOf: string; stale: boolean; state: "warn" | "ok" }
    /** No sample is stored: nothing has said, which is not the same as fine. */
    | { kind: "never_reported" };
}

/** One outage's span, for the summary strip's last-7-days figures (SATL-215). */
export interface OutageSpan {
  openedAt: string;
  /** Null while it is still open. */
  resolvedAt: string | null;
}

/** What the summary strip needs that the listed incidents cannot say (SATL-215). */
export interface AlertsSummary {
  /** How many services the evaluator watches. */
  watched: number;
  /** Good checks in a row before an open incident recovers: what "Recovery: waiting" waits for. */
  recoveryChecks: number;
  /**
   * Every outage that was open at any time since `since` (seven days before `generatedAt`), newest
   * first, so the board can count them, add their minutes and bucket them into days. `truncated` when
   * more exist than are listed: the figures are then "at least", never a complete-looking total.
   */
  week: { since: string; spans: OutageSpan[]; truncated: boolean };
}

export interface AlertsResponse {
  generatedAt: string;
  /** Detection itself: a value only while the evaluator is running. `open` is the count of open incidents. */
  evaluator: Reading<{ open: number }>;
  channels: {
    catenary: CatenaryChannel;
    directPush: NotWired;
    offBoxHeartbeat: NotWired;
    switchyardFiling: NotWired;
  };
  /** Only the rules in force. A list so a second group can be added without a new shape. */
  rules: AlertRule[];
  /** Open ones first, then the most recent. */
  incidents: AlertIncident[];
  /** True when older incidents exist than the list holds. */
  moreIncidents: boolean;
  summary: AlertsSummary;
  /**
   * Warnings (SATL-193): listed apart from `incidents`, and not counted in `evaluator.open`. The
   * services in them are up.
   */
  warnings: { incidents: AlertWarning[]; more: boolean; watched: WatchedFeature[] };
}
