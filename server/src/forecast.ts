import { DAY_MS } from "./store/types.js";

export interface DailyDiskPoint {
  /** Any moment inside the day the sample stands for. */
  ts: Date;
  usedBytes: number;
}

export type DiskForecast =
  | { kind: "days_to_full"; days: number }
  | { kind: "not_filling" }
  /**
   * Too little current history to fit: fewer than 30 distinct UTC days since the last
   * cleanup, or the newest point is stale. `daysOfHistory` counts the days of the segment
   * that would be fitted, so the UI can say how close it is.
   */
  | { kind: "not_enough_history"; daysOfHistory: number }
  /** A NaN or non-positive input: there is no honest number, and no honest "not filling". */
  | { kind: "not_forecastable" };

/** Below this many distinct days a slope is an anecdote, not a trend. */
export const MIN_FORECAST_DAYS = 30;
/** The newest point must be this recent, or the line describes a disk we have not seen lately. */
export const MAX_STALENESS_DAYS = 2;
/**
 * A day-over-day fall larger than this fraction of the disk is a cleanup or a delete, not
 * growth noise, and it ends the segment that is fitted. Rollups are kept forever, so
 * without it a 200 GB delete years ago flattens every later slope to "not filling".
 */
export const CLEANUP_DROP_FRACTION = 0.02;
/** More than this is not a forecast anyone should plan by (and jitter yields ~1e15 days). */
export const MAX_FORECAST_DAYS = 3650;

/**
 * Days until `usedBytes` reaches `totalBytes`, by an ordinary least-squares line over the
 * series since the last cleanup (read-time only; nothing is stored). `now` is supplied so
 * the staleness rule has the caller's clock, not the wall clock.
 *
 * Needs 30 distinct UTC days with a sample in the fitted segment: fewer is
 * `not_enough_history`, never a number, because a week of a big download extrapolates to a
 * date that means nothing. That includes regrowth after a cleanup shorter than 30 days.
 * Gaps are fine: the fit uses each point's real day, so a missing day neither shifts nor
 * flattens the line.
 *
 * The distance is taken from the fitted line at the newest point, not from the newest raw
 * sample, so one noisy last reading does not move the answer by itself. A slope of zero or
 * less, or a fill date beyond ten years, is `not_filling`. A disk already at or past total
 * is 0 days.
 */
export function forecastDiskFull(
  series: readonly DailyDiskPoint[],
  totalBytes: number,
  now: Date,
): DiskForecast {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || Number.isNaN(now.getTime())) {
    return { kind: "not_forecastable" };
  }
  if (series.some((p) => !Number.isFinite(p.usedBytes) || Number.isNaN(p.ts.getTime()))) {
    return { kind: "not_forecastable" };
  }
  // One point per UTC day, the latest of the day, so intraday samples do not weight a day.
  const byDay = new Map<number, number>();
  for (const p of [...series].sort((a, b) => a.ts.getTime() - b.ts.getTime())) {
    byDay.set(Math.floor(p.ts.getTime() / DAY_MS), p.usedBytes);
  }
  const all = [...byDay.entries()].sort((a, b) => a[0] - b[0]);

  let start = 0;
  for (let i = 1; i < all.length; i++) {
    if (all[i - 1]![1] - all[i]![1] > CLEANUP_DROP_FRACTION * totalBytes) start = i;
  }
  const seg = all.slice(start);
  const newestDay = seg.at(-1)?.[0];
  if (
    newestDay === undefined ||
    seg.length < MIN_FORECAST_DAYS ||
    Math.floor(now.getTime() / DAY_MS) - newestDay > MAX_STALENESS_DAYS
  ) {
    return { kind: "not_enough_history", daysOfHistory: seg.length };
  }

  const n = seg.length;
  const mx = seg.reduce((a, [x]) => a + x, 0) / n;
  const my = seg.reduce((a, [, y]) => a + y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of seg) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
  }
  const slope = sxy / sxx; // bytes per day; sxx > 0 because the days are distinct
  if (!(slope > 0)) return { kind: "not_filling" };
  const days = Math.max(0, (totalBytes - (my + slope * (newestDay - mx))) / slope);
  return days > MAX_FORECAST_DAYS ? { kind: "not_filling" } : { kind: "days_to_full", days };
}
