// Host metric names and the backup result codes, defined once: the host collectors
// write them, the forecast and the Overview box card (SATL-28) read them.

export const HOST_METRIC = {
  diskUsedBytes: "disk_used_bytes",
  diskTotalBytes: "disk_total_bytes",
  memUsedBytes: "mem_used_bytes",
  memTotalBytes: "mem_total_bytes",
  gpuMemUsedBytes: "gpu_mem_used_bytes",
  gpuMemTotalBytes: "gpu_mem_total_bytes",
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
