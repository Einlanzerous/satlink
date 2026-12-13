// The response of `GET /api/box` (SATL-142), shared by the server that builds it and The box
// board that draws it. Docs: docs/api.md.
//
// The same rule as the Overview: a value with no data is never a number. Current figures are
// Readings; a chart's bucket with no sample is its own kind, never a 0.

import type { BoxCard, NotWired, Reading } from "./overview";

export const BOX_RANGES = ["24h", "7d", "30d"] as const;
export type BoxRange = (typeof BOX_RANGES)[number];

/** The chart grain of each range: `buckets` of `bucketSeconds`, the last one still filling. */
export const BOX_RANGE_SPECS: Record<BoxRange, { bucketSeconds: number; buckets: number }> = {
  "24h": { bucketSeconds: 600, buckets: 144 },
  "7d": { bucketSeconds: 3600, buckets: 168 },
  "30d": { bucketSeconds: 14_400, buckets: 180 },
};

/** One bucket of a chart, `at` its start. `unavailable` is a gap. */
export type BoxPoint = { at: string } & (
  { kind: "value"; mean: number; max: number } | { kind: "unavailable"; reason: "no_samples" }
);

export interface BoxSeries {
  points: BoxPoint[];
  /**
   * The series' first stored sample, when it falls inside the range: everything before it is
   * "no history yet", which is not a gap. Null when the history reaches back past the range.
   */
  since: string | null;
}

/** A memory chart: the series in bytes and the total it is drawn against. */
export interface BoxCapacitySeries extends BoxSeries {
  totalBytes: number;
}

export const BOX_TEMP_LINES = ["cpu", "gpu", "nvme"] as const;
export type BoxTempLine = (typeof BOX_TEMP_LINES)[number];

export type SensorSource = "cpu" | "gpu" | "drive" | "board" | "nic" | "other";

export interface SensorRow {
  id: string;
  label: string;
  source: SensorSource;
  /** The newest sample in the last 24 hours, taken at `asOf`. */
  celsius: number;
  asOf: string;
  stale: boolean;
  /** The highest stored sample of the last 24 hours. */
  max24h: number;
}

export interface HottestSensor {
  label: string;
  celsius: number;
}

/** Change of a drive's used bytes since `from`, the oldest hourly rollup within 30 days. */
export type DiskGrowth =
  { kind: "value"; bytes: number; from: string } | { kind: "unavailable"; reason: "no_samples" };

export interface BoxContainerRow {
  name: string;
  usedBytes: number;
  /** Null: the container has no memory limit. */
  limitBytes: number | null;
  /** Against the hourly mean of seven days ago; unavailable when there is none. */
  change7d: { kind: "value"; bytes: number } | { kind: "unavailable"; reason: "no_samples" };
  /** Six-hour means over seven days, oldest first; null is a gap, never 0. */
  trend: Array<number | null>;
}

export interface BoxResponse {
  generatedAt: string;
  range: BoxRange;
  /** The charts' span: the start of the first bucket and the end of the last. */
  from: string;
  to: string;
  now: {
    cpuPercent: Reading<number>;
    load: Reading<{ load1: number; load5: number; load15: number }>;
    uptime: Reading<{ seconds: number; bootedAt: string }>;
    gpuBusyPercent: Reading<number>;
    gpuPowerW: Reading<number>;
    gpuFanRpm: Reading<number>;
    hottest: Reading<HottestSensor>;
    /** The first NVMe drive by address, for the line under the hottest sensor. */
    drive: Reading<HottestSensor>;
  };
  /** The same readings the Overview's card draws, built by the same code. */
  memory: BoxCard["memory"];
  gpu: BoxCard["gpu"];
  backup: BoxCard["backup"];
  disks: BoxCard["disks"];
  /** By mount, for the mounts of `disks`. */
  diskGrowth: Record<string, DiskGrowth>;
  charts: {
    cpu: Reading<BoxSeries>;
    memory: Reading<BoxCapacitySeries>;
    gpu: Reading<{ cards: Array<BoxCapacitySeries & { card: string }> }>;
    temps: Array<{ line: BoxTempLine; reading: Reading<BoxSeries> }>;
  };
  containers: Reading<{ rows: BoxContainerRow[] }>;
  /** Two groups because two collectors: one failing does not hide the other. */
  sensors: { board: Reading<SensorRow[]>; gpu: Reading<SensorRow[]> };
  network: NotWired;
  diskIo: NotWired;
  storageUse: NotWired;
}
