// Pure formatters shared by the boards. None of them ever turns a missing input into a number:
// callers pass what exists and render the reading's own state for what does not.

const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

export function formatBytes(bytes: number): string {
  return bytes >= TIB ? `${(bytes / TIB).toFixed(2)} TB` : `${(bytes / GIB).toFixed(1)} GB`;
}

export function formatPercent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86_400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} d`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local clock time, with the date only when it is not today: "14:03" or "9 Nov 14:03". */
export function formatTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString()
    ? clock
    : `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${clock}`;
}

/** The 12-hour hour of a local `Date` with its suffix: 0 is "12", 12 is "12", never "0". */
const twelve = (d: Date): { hour: number; ampm: "a" | "p" } => ({
  hour: d.getHours() % 12 || 12,
  ampm: d.getHours() < 12 ? "a" : "p",
});

/**
 * A chart x tick in local time, as short as it can be: "2a", "12p", and "2:30a" only when the zone
 * puts the hour off a whole hour. 12-hour on purpose (SATL-65): the owner reads am/pm, and two
 * characters fit a 360 px plot where "02:00" collided.
 */
export function formatTick(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const { hour, ampm } = twelve(d);
  return d.getMinutes() === 0 ? `${hour}${ampm}` : `${hour}:${pad(d.getMinutes())}${ampm}`;
}

/** `formatTime` in 12-hour form for the chart's tooltips and text alternative: "2:03 pm" or "9 Nov 2:03 pm". */
export function formatTime12(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const { hour, ampm } = twelve(d);
  const clock = `${hour}:${pad(d.getMinutes())} ${ampm}m`;
  return d.toDateString() === now.toDateString()
    ? clock
    : `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${clock}`;
}

/** The time with seconds, and the date only when it is not today: "14:03:09" or "9 Nov 14:03:09". */
export function formatClock(date: Date, now: Date = new Date()): string {
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return date.toDateString() === now.toDateString()
    ? clock
    : `${date.getDate()} ${date.toLocaleString("en-GB", { month: "short" })} ${clock}`;
}

export interface Latency {
  value: string;
  unit: "ms" | "s" | "min";
}

/** A latency in the unit a person reads it in: 61 ms, 2.4 s, 13 min (never 780178.8 ms). */
export function scaleLatency(ms: number): Latency {
  const one = (v: number) => String(Math.round(v * 10) / 10);
  // Round first, then pick the unit: 999.6 ms is "1 s", never "1000 ms".
  if (Math.round(ms) < 1000) return { value: String(Math.round(ms)), unit: "ms" };
  if (Math.round(ms / 100) / 10 < 60) return { value: one(ms / 1000), unit: "s" };
  return { value: one(ms / 60_000), unit: "min" };
}
