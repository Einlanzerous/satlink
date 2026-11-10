import { DAY_MS } from "./store/types.js";

export interface DailyDiskPoint {
  /** Any moment inside the day the sample stands for. */
  ts: Date;
  usedBytes: number;
}

export type DiskForecast =
  | { kind: "days_to_full"; days: number }
  | { kind: "not_filling" }
  /** `daysOfHistory` is how many distinct UTC days had a sample, so the UI can say how close. */
  | { kind: "not_enough_history"; daysOfHistory: number };

/** Below this many distinct days a slope is an anecdote, not a trend. */
export const MIN_FORECAST_DAYS = 30;

/**
 * Days until `usedBytes` reaches `totalBytes`, by an ordinary least-squares line over the
 * whole series (read-time only; nothing is stored). Needs 30 distinct UTC days with a
 * sample: fewer is `not_enough_history`, never a number, because a week of a big download
 * extrapolates to a date that means nothing. Gaps are fine: the fit uses each point's real
 * day, so a missing day neither shifts nor flattens the line.
 *
 * The distance is taken from the fitted line at the newest point, not from the newest raw
 * sample, so one noisy last reading does not move the answer by itself. A slope of zero or
 * less is `not_filling`. A disk already at or past total is 0 days.
 */
export function forecastDiskFull(
  series: readonly DailyDiskPoint[],
  totalBytes: number,
): DiskForecast {
  const days = new Map<number, number>();
  // One point per UTC day, the latest of the day, so intraday samples do not weight a day.
  for (const p of [...series].sort((a, b) => a.ts.getTime() - b.ts.getTime())) {
    const day = Math.floor(p.ts.getTime() / DAY_MS);
    days.set(day, p.usedBytes);
  }
  if (days.size < MIN_FORECAST_DAYS)
    return { kind: "not_enough_history", daysOfHistory: days.size };

  const xs = [...days.keys()];
  const ys = [...days.values()];
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - mx) ** 2;
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  const slope = sxy / sxx; // bytes per day; sxx > 0 because the days are distinct
  if (!(slope > 0)) return { kind: "not_filling" };
  const fittedNow = my + slope * (Math.max(...xs) - mx);
  return { kind: "days_to_full", days: Math.max(0, (totalBytes - fittedNow) / slope) };
}
