import type { ServiceRange } from "@satlink/shared";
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

/** One router's samples of one metric in one chart bucket (settled minutes only). */
export interface ChartRow {
  /** The router name (before the `@`), which `attributedTo` maps to a target. */
  target: string;
  metric: string;
  /** Whole buckets since the epoch: floor(epoch seconds / bucketSeconds). */
  bucket: number;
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
  /** The chart's range, validated by the route. */
  range: ServiceRange;
  /** The service's routers by bucket over the chart's window, settled minutes only. */
  chartRows: ChartRow[];
  ledger: Snapshot["ledger"];
  /**
   * Distinct reported deploy times in the ledger runs from the earlier of the chart window's start
   * and 24 h ago, with when each was last seen. The 24 h figures use only those seen in the last 24 h.
   */
  reportedDeploys: Array<{ reportedAtS: number; seen: Date }>;
}
