// The numbers of the connection rules (docs/ui.md, "Connection loss"), shared by the polled
// readers and the held navigation.

/** Consecutive failed reads before anything is flagged. */
export const FAILURE_THRESHOLD = 4;

/** Waits after the 1st, 2nd and 3rd failure in a row; the last one repeats until a success. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000] as const;

/** Data older than its poll interval plus this is flagged by the first failed read. */
export const OLD_DATA_GRACE_MS = 5 * 60_000;

/** The wait before the next read, after `failures` (1 or more) failed reads in a row. */
export function retryDelay(failures: number): number {
  return RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1] ?? RETRY_DELAYS_MS[0];
}
