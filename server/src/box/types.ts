import type { BoxRange } from "@satlink/shared";
import type { BoxSnapshot } from "../overview/box-card.js";
import type { CollectorStatus } from "../collector/status.js";

/** One chart bucket with at least one sample; `bucket` counts whole bucket lengths since the epoch. */
export interface SeriesBucket {
  bucket: number;
  mean: number;
  max: number;
}

/** One hourly rollup of one container's memory. */
export interface ContainerHour {
  subject: string;
  hourIdx: number;
  n: number;
  sum: number;
}

/**
 * Everything the pure assembly reads: store contents plus the registered collectors' status.
 * Built by `readBox` in production and by hand in unit tests.
 */
export interface BoxStoreSnapshot extends BoxSnapshot {
  range: BoxRange;
  statuses: ReadonlyMap<string, CollectorStatus>;
  /** Highest stored temperature of the last 24 hours, by `latestKey`. */
  tempMax: ReadonlyMap<string, number>;
  /** The chart series' buckets, and each series' first stored sample, by `latestKey`. */
  series: ReadonlyMap<string, SeriesBucket[]>;
  firstSeen: ReadonlyMap<string, Date>;
  /** By disk subject: the oldest hourly rollup of used bytes within 30 days. */
  growthBase: ReadonlyMap<string, { at: Date; value: number }>;
  containerHours: readonly ContainerHour[];
}
