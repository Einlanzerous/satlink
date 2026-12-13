// The response of `GET /api/delivery` (SATL-143), shared by the server that builds it and the
// Delivery board that draws it. Docs: docs/api.md.
//
// Everything comes from the ledger samples the store already holds. The Overview's rule holds: what
// the ledger cannot say is a named kind, never a 0 and never a blank that reads as fine.

import type { DeliveryState } from "./index";
import type { Reading } from "./overview";

/** The environment keys of the two version columns. The samples carry no production flag. */
export const DELIVERY_PROD_ENV = "prod";
export const DELIVERY_DEV_ENV = "dev";

/**
 * The states "Needs attention" lists, worst first; the versions table sorts by the same order.
 * `in_flight`, `no_version`, `never_observed` and `not_probed` are not faults and are not listed.
 */
export const ATTENTION_STATES = [
  "failed",
  "rolled_back",
  "unreachable",
  "stopped_reporting",
  "claimed_not_confirmed",
] as const satisfies readonly DeliveryState[];
export type AttentionState = (typeof ATTENTION_STATES)[number];

export const isAttentionState = (s: DeliveryState): s is AttentionState =>
  (ATTENTION_STATES as readonly DeliveryState[]).includes(s);

/** One environment of one service in the newest ledger run. */
export type DeliveryEnvCell =
  /** `version` is the one the ledger's probe last confirmed, or null. Never a reported one. */
  | { kind: "state"; state: DeliveryState; version: string | null }
  /** The ledger's run has no row for this service in this environment. */
  | { kind: "no_record" };

/** Dev against prod, as Switchyard's drift says. */
export type DeliveryDrift =
  | { kind: "ahead"; releases: number; since: string | null }
  /** A measured zero releases ahead: nothing is waiting. */
  | { kind: "in_step" }
  /** Dev and prod are not both observed, or another tier leads. Not the same as in step. */
  | { kind: "not_comparable" };

/** The newest succeeded deploy REPORT of a service, in whichever environment. A claim. */
export type DeliveryDeploy =
  | { kind: "reported"; at: string }
  /** No sample: nothing succeeded was reported, or each environment's newest deploy is not a success. */
  | { kind: "none" }
  /** The reporter's time is ahead of this server's clock, so it is not a deploy yet. */
  | { kind: "future"; at: string };

export interface DeliveryRow {
  service: string;
  prod: DeliveryEnvCell;
  dev: DeliveryEnvCell;
  drift: DeliveryDrift;
  lastDeploy: DeliveryDeploy;
}

/** How long a pair has been in its state, from the samples Satlink still holds. */
export interface DeliverySince {
  /** The first sample of the unbroken run of this state that reaches the newest run. */
  at: string;
  /**
   * False when the run is not known to start there: it reaches back to the oldest sample held, or
   * to a gap in the collector's history. The pair has then been so for at least this long.
   */
  exact: boolean;
}

export interface DeliveryAttention {
  service: string;
  env: string;
  state: AttentionState;
  version: string | null;
  since: DeliverySince;
}

export interface LongestWait {
  service: string;
  devVersion: string | null;
  since: string;
}

export interface DeliveryBoard {
  /** Services in the newest ledger run. */
  services: number;
  /** Services dev and prod can be compared on, and how many of them dev is ahead on. */
  comparable: number;
  ahead: number;
  /** The oldest dated wait among the services ahead; null when there is none. */
  longestWait: LongestWait | null;
  /** Services ahead with no first-seen date: the longest wait may be longer than it says. */
  undatedAhead: number;
  /** Worst first, then longest standing. */
  attention: DeliveryAttention[];
  /** Attention first, then longest wait, then by name. */
  rows: DeliveryRow[];
}

export interface DeliveryResponse {
  generatedAt: string;
  board: Reading<DeliveryBoard>;
}

/** A last reported deploy this old is worth a look for library and security updates. */
export const DEPLOY_AGE_AMBER_DAYS = 30;
export const DEPLOY_AGE_RED_DAYS = 90;

export type DeployAgeBand = "recent" | "amber" | "red";

const DAY = 86_400_000;

/** Both thresholds are inclusive: 30 days old is amber, 90 is red. */
export function deployAgeBand(ageMs: number): DeployAgeBand {
  if (ageMs >= DEPLOY_AGE_RED_DAYS * DAY) return "red";
  if (ageMs >= DEPLOY_AGE_AMBER_DAYS * DAY) return "amber";
  return "recent";
}
