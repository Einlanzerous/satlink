import type { CollectorStatus } from "../collector/status.js";
import type { Latest, Snapshot, TrafficRow } from "../overview/types.js";

/** A target's probe states over the windows, counted from raw samples. */
export interface ProbeHistory {
  /** Probe samples per stored state code in the last 24 h, 7 d and 30 d. */
  h24: ReadonlyMap<number, number>;
  d7: ReadonlyMap<number, number>;
  d30: ReadonlyMap<number, number>;
  /** The oldest and newest probe sample ever stored for the target (retention bounds the oldest). */
  oldest: Date;
  newest: Date;
}

/** One router's samples of one metric in one UTC hour. */
export interface TrafficHour {
  /** The router name (before the `@`), which `attributedTo` maps to a target. */
  target: string;
  metric: string;
  /** Whole hours since the epoch (UTC). */
  hourIdx: number;
  n: number;
  max: number;
  sum: number;
  last: Date;
}

/**
 * Everything the pure assembly reads for one service: store contents plus the registered
 * collectors' status. Built by `readServiceSnapshot` in production and by hand in unit tests.
 */
export interface ServiceSnapshot {
  now: Date;
  statuses: ReadonlyMap<string, CollectorStatus>;
  name: string;
  /** The probe targets of this service: the prod face and the `-dev` face, when each exists. */
  targets: { prod?: string; dev?: string };
  /** The newest probe and Docker samples of those targets. */
  latest: Latest;
  probeHistory: ReadonlyMap<string, ProbeHistory>;
  /** The last hour of each of the service's routers (the Overview's current reading). */
  traffic: TrafficRow[];
  routerAliases: ReadonlyMap<string, string>;
  /** The service's routers by hour over the last 24 h. */
  trafficHours: TrafficHour[];
  ledger: Snapshot["ledger"];
  /** Distinct reported deploy times in the last 24 h of ledger runs, with when each was last seen. */
  reportedDeploys: Array<{ reportedAtS: number; seen: Date }>;
}
