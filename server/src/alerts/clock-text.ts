// The clock times in a posted alert (SATL-214): the estate's local time, short form. The full UTC
// stamp stays on the incident row, and the Alerts page shows it.

const ZONE = "America/Chicago";

const parts = (d: Date, opts: Intl.DateTimeFormatOptions): Record<string, string> =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, ...opts })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );

/** `14:27`. `hourCycle: "h23"` because `hour12: false` prints `24:05` at local midnight in some engines. */
export function localTime(d: Date): string {
  const p = parts(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${p.hour}:${p.minute}`;
}

const localDay = (d: Date): string => {
  const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${p.year}-${p.month}-${p.day}`;
};

const localDate = (d: Date): string => {
  const p = parts(d, { month: "short", day: "numeric" });
  return `${p.month} ${p.day}`;
};

/** `Dec 31 14:27`. The date is always there: a post can reach Catenary up to 24 h after its event. */
export const localStamp = (d: Date): string => `${localDate(d)} ${localTime(d)}`;

/**
 * `Dec 31 14:27 → 14:38`, or `Dec 30 23:50 → Dec 31 00:10` when the two fall on different local
 * days. The zone is not printed, so the hour that repeats at the fall-back change is ambiguous; the
 * duration beside it is computed from the instants and stays true.
 */
export function localSpan(from: Date, to: Date): string {
  return localDay(from) === localDay(to)
    ? `${localStamp(from)} → ${localTime(to)}`
    : `${localStamp(from)} → ${localStamp(to)}`;
}
