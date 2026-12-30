// The response of `GET /api/alerts` (SATL-185), shared by the server that builds it and the Alerts
// board that draws it. Docs: docs/api.md.
//
// The Overview's rule holds: what is not known is a named kind, never a 0 and never a blank that
// reads as fine. Nothing here identifies the Catenary conversation, the person or the token.

import type { NotWired, Reading } from "./overview";

/** Whether a post reached Catenary. A post is the message about one incident event. */
export type PostState =
  | { kind: "posted"; at: string }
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
  severity: "err";
  /** Fixed text built from the same constants the evaluator uses. */
  when: string;
  goesTo: string;
  how: string;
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
}
