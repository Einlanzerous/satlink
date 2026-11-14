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

export function formatClock(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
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
