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
