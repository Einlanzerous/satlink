// Host metric names and the backup result codes, defined once: the host collectors
// write them, the forecast and the Overview box card (SATL-28) read them.

export const HOST_METRIC = {
  diskUsedBytes: "disk_used_bytes",
  diskTotalBytes: "disk_total_bytes",
  /** st_dev of the mount: two paths on one filesystem report the same id (SATL-62). Absent when unreadable. */
  diskDeviceId: "disk_device_id",
  memUsedBytes: "mem_used_bytes",
  memTotalBytes: "mem_total_bytes",
  gpuMemUsedBytes: "gpu_mem_used_bytes",
  gpuMemTotalBytes: "gpu_mem_total_bytes",
  /** Stored, not shown (SATL-63). Each is absent when its sensor is unreadable. */
  gpuTempEdgeC: "gpu_temp_edge_c",
  gpuTempJunctionC: "gpu_temp_junction_c",
  gpuTempMemC: "gpu_temp_mem_c",
  gpuPowerW: "gpu_power_w",
  gpuBusyPercent: "gpu_busy_percent",
  gpuFanRpm: "gpu_fan_rpm",
  /** Stored, not shown (SATL-158), as are uptime, load and temperatures. Busy share of all CPUs. */
  cpuBusyPercent: "cpu_busy_percent",
  load1m: "load_1m",
  load5m: "load_5m",
  load15m: "load_15m",
  uptimeS: "uptime_s",
  /** One series per hwmon sensor, degrees Celsius. GPU temperatures have their own metrics. */
  tempC: "temp_c",
  /** Epoch seconds of a destination's last successful backup. Absent until one succeeded. */
  backupLastSuccessEpochS: "backup_last_success_epoch_s",
  /** One of BACKUP_RESULT. */
  backupResult: "backup_result",
} as const;

/**
 * The result of a backup destination's latest nightly run. Codes start at 1 so no
 * state is ever stored as 0: zero would read as "nothing" and a missing reading is
 * the absence of a sample, not a code.
 */
export const BACKUP_RESULT = {
  /** Has succeeded, no consecutive misses, and no attempt newer than the last success. */
  ok: 1,
  /** consecutive_misses > 0: the latest nights failed or were skipped. */
  missed: 2,
  /**
   * The latest attempt is not a success and no miss is counted: never succeeded yet, or
   * last_attempt_at is newer than last_success_at. That is what a run killed before it
   * recorded its miss leaves, and also a run in progress, which reads this way until it
   * finishes.
   */
  attemptNotSucceeded: 3,
  /** The destination is configured but no attempt has ever been recorded. */
  neverRun: 4,
} as const;
export type BackupResult = (typeof BACKUP_RESULT)[keyof typeof BACKUP_RESULT];

/**
 * Storage thresholds (SATL-62), as the fraction of the disk still free. A drive at or below
 * the yellow line is yellow, at or below the red line red. The bounds are inclusive: exactly
 * 15% free is yellow, exactly 7% free is red.
 */
export const STORAGE_YELLOW_FREE_FRACTION = 0.15;
export const STORAGE_RED_FREE_FRACTION = 0.07;

export type StorageTone = "ok" | "yellow" | "red";

/** Worst last, so a larger index is higher on the scale. */
export const STORAGE_TONE_ORDER: readonly StorageTone[] = ["ok", "yellow", "red"];

/**
 * The colour of one readable drive. Free is total minus used, the same definition the
 * collector uses (reserved blocks count as used), so this reads a little redder than `df`.
 * The division is correctly rounded, so a ratio of exactly 15/100 equals the 0.15 constant.
 * Throws on a total that is not positive or a used that is outside 0..total: the caller
 * passes a reading, and a claim about nothing has no colour.
 */
export function storageTone(usedBytes: number, totalBytes: number): StorageTone {
  if (!(totalBytes > 0) || !(usedBytes >= 0) || usedBytes > totalBytes) {
    throw new RangeError("storageTone needs 0 <= used <= total and total > 0");
  }
  const freeFraction = (totalBytes - usedBytes) / totalBytes;
  if (freeFraction <= STORAGE_RED_FREE_FRACTION) return "red";
  if (freeFraction <= STORAGE_YELLOW_FREE_FRACTION) return "yellow";
  return "ok";
}
