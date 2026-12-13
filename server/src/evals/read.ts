import { sql } from "drizzle-orm";
import {
  PR_ROUNDS_METRIC,
  PR_ROUNDS_WINDOWS,
  prRoundsSubject,
} from "../collector/collectors/pr-rounds/metrics.js";
import { latestSample } from "../store/samples.js";
import type { Db } from "../store/types.js";

export type PrRoundsRow = {
  subject: string;
  metric: string;
  value: number;
  labels: Record<string, unknown> | null;
};

/** The newest `pr-rounds` run's samples, both windows: one run, so no figure mixes two. */
export interface PrRoundsRun {
  ts: Date;
  rows: PrRoundsRow[];
}

/**
 * Raw samples only, never the rollup: an hour of percentiles there is a mean or a max of them,
 * which is not a percentile (docs/collectors/pr-rounds.md). Past the 30-day raw retention there is
 * nothing to show, which is the truth.
 */
export async function readPrRounds(db: Db): Promise<PrRoundsRun | null> {
  const newest = await latestSample(db, prRoundsSubject("7d"), PR_ROUNDS_METRIC.prs);
  if (!newest) return null;
  const rows = await db.execute<PrRoundsRow>(sql`
    SELECT subject, metric, value, labels FROM samples
    WHERE ts = ${newest.ts.toISOString()}::timestamptz
      AND subject IN (${sql.join(
        PR_ROUNDS_WINDOWS.map((w) => sql`${prRoundsSubject(w)}`),
        sql`, `,
      )})
  `);
  return { ts: newest.ts, rows: [...rows] };
}
