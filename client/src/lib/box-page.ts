import type {
  BoxContainerRow,
  BoxPoint,
  BoxRange,
  BoxSeries,
  BoxTempLine,
  DiskGrowth,
  SensorSource,
} from "@satlink/shared";
import { formatBytes } from "./format";
import { assertNever } from "./reading";

// How The box reads its own kinds (invariant 16): a chart bucket, a week's change and a drive's
// growth are each interpreted here and nowhere else.

/** A chart's line values: a bucket with no sample is a gap, never 0. */
export function seriesValues(points: readonly BoxPoint[]): Array<number | null> {
  return points.map((p) => {
    switch (p.kind) {
      case "value":
        return p.mean;
      case "unavailable":
        return null;
      default:
        return assertNever(p);
    }
  });
}

/** The highest stored sample in the range, or null when there is none. */
export function seriesPeak(points: readonly BoxPoint[]): number | null {
  return points.reduce<number | null>((peak, p) => {
    switch (p.kind) {
      case "value":
        return peak === null || p.max > peak ? p.max : peak;
      case "unavailable":
        return peak;
      default:
        return assertNever(p);
    }
  }, null);
}

/** How much of the chart, from the left, has no history yet: 0 to 1. */
export function noHistoryShare(series: BoxSeries, from: string, to: string): number {
  if (series.since === null) return 0;
  const span = Date.parse(to) - Date.parse(from);
  return Math.min(1, Math.max(0, (Date.parse(series.since) - Date.parse(from)) / span));
}

/** "1 Dec", with the clock time on the range where a day is too coarse to place it. */
export function formatSince(iso: string, range: BoxRange): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const day = `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`;
  if (range !== "24h") return day;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const RANGE_AGO: Record<BoxRange, string> = {
  "24h": "24 h ago",
  "7d": "7 d ago",
  "30d": "30 d ago",
};

export const RANGE_LABEL: Record<BoxRange, string> = { "24h": "24 h", "7d": "7 d", "30d": "30 d" };

export const TEMP_LINE: Record<BoxTempLine, { label: string; tone: ChartTone }> = {
  cpu: { label: "CPU package", tone: "accent" },
  gpu: { label: "GPU junction", tone: "bad" },
  nvme: { label: "NVMe 1", tone: "info" },
};

export type ChartTone = "accent" | "bad" | "info";

export const SOURCE_LABEL: Record<SensorSource, string> = {
  cpu: "CPU",
  gpu: "GPU",
  drive: "Drive",
  board: "Board",
  nic: "Network card",
  other: "Other",
};

/** A signed size that reads "0" when it rounds to nothing, so no "+0.0 GB" or "-0.0 GB". */
export function formatChange(bytes: number): string {
  const size = formatBytes(Math.abs(bytes));
  if (Number.parseFloat(size) === 0) return "0";
  return `${bytes > 0 ? "+" : "−"}${size}`;
}

export function changeText(change: BoxContainerRow["change7d"]): string {
  switch (change.kind) {
    case "value":
      return formatChange(change.bytes);
    case "unavailable":
      return "no history";
    default:
      return assertNever(change);
  }
}

/** "+38.0 GB in 30 d"; a shorter history says since when. */
export function growthText(growth: DiskGrowth, now: string): string {
  switch (growth.kind) {
    case "value": {
      const days = Math.round((Date.parse(now) - Date.parse(growth.from)) / 86_400_000);
      const since = days < 30 ? `, history starts ${formatSince(growth.from, "30d")}` : "";
      return `${formatChange(growth.bytes)} in ${days} d${since}`;
    }
    case "unavailable":
      return "No growth figure yet: under a day of stored history.";
    default:
      return assertNever(growth);
  }
}
