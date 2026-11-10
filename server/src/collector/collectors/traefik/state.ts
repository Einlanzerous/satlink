import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { collectorRuns, collectorState } from "../../../schema";
import type { Db } from "../../../store/types";
import type { RollupState } from "./rollup";

const STATE_KEY = "access-log-position";

const Position = z.object({
  inode: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  headLen: z.number().int().min(0).max(256),
  headSha1: z.string(),
});
const State = z.object({
  pos: Position,
  lastCompleteMinute: z.number().int().nullable(),
  lastLine: z.number().nullable(),
  routers: z.record(z.string(), z.number()),
  gaps: z.array(z.object({ from: z.number(), to: z.number().nullable() })),
  rotated: z.object({ ino: z.number(), size: z.number() }).nullable(),
});

/** Persistence the collector needs, injectable so the unit tier runs without a database. */
export interface RollupStore {
  /** The saved state, or null when there is none or it is not ours (a restart from the
   * start is safe: samples are idempotent and the rollup is a pure function of the log). */
  load(): Promise<RollupState | null>;
  save(state: RollupState): Promise<void>;
  /** Did a run of this collector that finished at or after `since` end `ok`? The state is
   * committed only once the samples it describes are known to be stored. It proves that SOME
   * ok run finished after `since`, not that this run's own write landed; with one instance
   * (no overlap, the scheduler's guarantee) the two are the same run. */
  wroteSince(since: Date): Promise<boolean>;
}

export function dbRollupStore(db: Db, collector: string, now: () => Date): RollupStore {
  return {
    async load() {
      const [row] = await db
        .select({ value: collectorState.value })
        .from(collectorState)
        .where(and(eq(collectorState.collector, collector), eq(collectorState.key, STATE_KEY)));
      const parsed = State.safeParse(row?.value);
      return parsed.success ? parsed.data : null;
    },
    async save(state) {
      const updatedAt = now();
      await db
        .insert(collectorState)
        .values({ collector, key: STATE_KEY, value: state, updatedAt })
        .onConflictDoUpdate({
          target: [collectorState.collector, collectorState.key],
          set: { value: state, updatedAt },
        });
    },
    async wroteSince(since) {
      const [run] = await db
        .select({ status: collectorRuns.status, finishedAt: collectorRuns.finishedAt })
        .from(collectorRuns)
        .where(eq(collectorRuns.collector, collector))
        .orderBy(desc(collectorRuns.startedAt))
        .limit(1);
      return run !== undefined && run.status === "ok" && run.finishedAt >= since;
    },
  };
}
