// Geometry shared by the sparkline and the Service charts. `null` is a gap: it breaks the line,
// it is never drawn at the baseline, so a missing hour cannot read as a measured zero.

export interface RunOptions {
  w: number;
  h: number;
  /** Value drawn at the bottom and at the top. */
  min: number;
  max: number;
  /** Plot a point at the middle of its slot (an hour) instead of at the slot's start. */
  centered?: boolean;
}

/** The x of slot `i` of `n`. */
export function slotX(i: number, n: number, { w, centered }: Pick<RunOptions, "w" | "centered">) {
  return centered === true ? ((i + 0.5) * w) / n : n > 1 ? (i * w) / (n - 1) : 0;
}

export function yOf(v: number, { h, min, max }: Pick<RunOptions, "h" | "min" | "max">): number {
  const range = max - min || 1;
  return h - 2 - ((v - min) / range) * (h - 4);
}

/** One SVG `points` string per unbroken run of known values. */
export function polylineRuns(points: Array<number | null>, opts: RunOptions): string[] {
  const runs: string[][] = [];
  let run: string[] | null = null;
  points.forEach((p, i) => {
    if (p === null) {
      run = null;
      return;
    }
    if (run === null) {
      run = [];
      runs.push(run);
    }
    run.push(`${slotX(i, points.length, opts).toFixed(1)},${yOf(p, opts).toFixed(1)}`);
  });
  // A single point still needs a segment to be visible.
  return runs.map((r) => (r.length === 1 ? `${r[0]} ${r[0]}` : r.join(" ")));
}

/** The smallest 1, 2, 4, 6, 8 or 10 times a power of ten that is at least `v` (and `floor`): even, so the mid tick is round. */
export function niceCeil(v: number, floor = 1): number {
  const target = Math.max(v, floor);
  if (!Number.isFinite(target) || target <= 0) return floor;
  const pow = 10 ** Math.floor(Math.log10(target));
  const m = target / pow;
  const step = [1, 2, 4, 6, 8, 10].find((c) => m <= c) ?? 10;
  // Rounded to kill binary noise (0.3 * 10 style products) before it reaches a label.
  return Math.round(step * pow * 1e9) / 1e9;
}

/** A value more than this many times the next-largest is an outlier: it must not set the scale. */
export const OUTLIER_FACTOR = 10;

export interface AxisScale {
  /** The value at the top of the axis: a round number. */
  max: number;
  /** Indices whose value is above `max`: drawn at the top with a marker, never dropped. */
  clipped: number[];
  /** The true largest known value, for an honest "peak" label; null when nothing is known. */
  peak: number | null;
}

/**
 * A scale the one largest value cannot flatten. Normally the axis is the next round number above the
 * largest value; but when that value is more than OUTLIER_FACTOR times the next-largest it is
 * clipped (and reported in `clipped`) so the rest of the series stays readable. A series with a
 * single non-zero value has no "next-largest" to compare with, so it is never clipped.
 */
export function axisScale(values: Array<number | null>, floor: number): AxisScale {
  const known = values.filter((v): v is number => v !== null).sort((a, b) => b - a);
  const top = known[0];
  if (top === undefined) return { max: niceCeil(0, floor), clipped: [], peak: null };
  const second = known[1] ?? 0;
  const max =
    second > 0 && top > OUTLIER_FACTOR * second ? niceCeil(second, floor) : niceCeil(top, floor);
  const clipped = values.flatMap((v, i) => (v !== null && v > max ? [i] : []));
  return { max, clipped, peak: top };
}

/** A tick or peak label: at most one decimal, thousands as "1.2k", never a long raw float. */
export function formatAmount(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${trim(v / 1_000_000)}M`;
  if (abs >= 1000) return `${trim(v / 1000)}k`;
  return trim(v);
}

const trim = (v: number): string => String(Math.round(v * 10) / 10);
