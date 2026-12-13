// The alert outbox: one row per watched service that has ever changed state (SATL-39). The row is
// written before the post is tried, so a retry or a restart reuses its `client_id`.

import { and, desc, eq, isNull } from "drizzle-orm";

import { alertState, samples } from "../schema.js";
import { clock, type Db } from "../store/types.js";
import type { JudgedSample } from "./judge.js";

export interface AlertState {
  subject: string;
  down: boolean;
  /** When the current state began, by the first sample that showed it. */
  since: Date;
  clientId: string;
  message: string;
  /** Null while the post is still owed. */
  postedAt: Date | null;
}

export interface AlertStore {
  states(): Promise<AlertState[]>;
  newestSamples(subject: string, metric: string, limit: number): Promise<JudgedSample[]>;
  /** A new transition replaces the row, including a post that never got through. */
  save(state: Omit<AlertState, "postedAt">): Promise<void>;
  markPosted(subject: string, clientId: string): Promise<void>;
}

export function dbAlertStore(db: Db): AlertStore {
  return {
    states: () => db.select().from(alertState),
    newestSamples: (subject, metric, limit) =>
      db
        .select({ ts: samples.ts, value: samples.value, labels: samples.labels })
        .from(samples)
        .where(and(eq(samples.subject, subject), eq(samples.metric, metric)))
        .orderBy(desc(samples.ts))
        .limit(limit),
    async save(state) {
      const row = { ...state, postedAt: null };
      await db
        .insert(alertState)
        .values(row)
        .onConflictDoUpdate({ target: alertState.subject, set: row });
    },
    async markPosted(subject, clientId) {
      await db
        .update(alertState)
        .set({ postedAt: clock.now() })
        .where(
          and(
            eq(alertState.subject, subject),
            eq(alertState.clientId, clientId),
            isNull(alertState.postedAt),
          ),
        );
    },
  };
}
