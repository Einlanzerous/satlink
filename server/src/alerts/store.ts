// The incident log (SATL-40): an incident row per outage and an append-only event log of what
// happened to it, including every attempt to post it to Catenary. All timestamps are the store
// clock, never a caller's, and opening or resolving writes the incident and its event together.

import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";

import { incidentEvents, incidents, samples, type IncidentState } from "../schema.js";
import { clock, type Db } from "../store/types.js";
import type { JudgedSample, Reading } from "./judge.js";

export interface Incident {
  id: string;
  subject: string;
  signal: string;
  state: IncidentState;
  openedAt: Date;
  resolvedAt: Date | null;
}

/** The two events that carry a message to post. */
export type PostableKind = "detected" | "resolved";

export interface OwedPost {
  incidentId: string;
  kind: PostableKind;
  /** When the event was written; the message is about this moment. */
  ts: Date;
  clientId: string;
  text: string;
}

export interface AlertStore {
  newestSamples(subject: string, metric: string, limit: number): Promise<JudgedSample[]>;
  /** The unresolved incidents, at most one per subject. */
  openIncidents(): Promise<Incident[]>;
  /**
   * Opens an incident and writes its `detected` event in one transaction. False when the subject
   * already has an open one (nothing is written then).
   */
  open(input: {
    subject: string;
    signal: Reading;
    /** When the failure began, by its first bad sample: the incident's `opened_at`. */
    since: Date;
    message: string;
  }): Promise<boolean>;
  /** Resolves the incident and writes its `resolved` event. False when it was not open. */
  resolve(incidentId: string, message: string): Promise<boolean>;
  /** `detected` and `resolved` events without a `post_ok`, oldest first. */
  owedPosts(): Promise<OwedPost[]>;
  recordPostOk(post: OwedPost): Promise<void>;
  recordPostFailed(post: OwedPost, reason: string): Promise<void>;
  /** Open incidents first, then the most recently opened others (for the Alerts page, SATL-185). */
  recentIncidents(limit: number): Promise<Incident[]>;
  /** The newest successful post, or null when none ever got through. */
  lastPostOk(): Promise<Date | null>;
}

/**
 * Catenary's dedup key for one event: a UUID derived from the incident id and the event kind
 * (version 5 layout), so every retry of it, in any process, sends the same one.
 */
export function clientIdFor(incidentId: string, kind: PostableKind): string {
  const h = createHash("sha256").update(`satlink:incident:${incidentId}:${kind}`).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const x = b.toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export function dbAlertStore(db: Db): AlertStore {
  const logPost = (post: OwedPost, kind: "post_ok" | "post_failed", detail: string) =>
    db.insert(incidentEvents).values({
      incidentId: post.incidentId,
      ts: clock.now(),
      kind,
      clientId: post.clientId,
      detail,
    });

  return {
    newestSamples: (subject, metric, limit) =>
      db
        .select({ ts: samples.ts, value: samples.value, labels: samples.labels })
        .from(samples)
        .where(and(eq(samples.subject, subject), eq(samples.metric, metric)))
        .orderBy(desc(samples.ts))
        .limit(limit),

    openIncidents: () => db.select().from(incidents).where(isNull(incidents.resolvedAt)),

    async open({ subject, signal, since, message }) {
      const now = clock.now();
      return db.transaction(async (tx) => {
        // The partial unique index decides: a second open incident for a subject inserts nothing.
        const [row] = await tx
          .insert(incidents)
          .values({ subject, signal, state: "detected", openedAt: since })
          .onConflictDoNothing()
          .returning({ id: incidents.id });
        if (!row) return false;
        await tx.insert(incidentEvents).values({
          incidentId: row.id,
          ts: now,
          kind: "detected",
          clientId: clientIdFor(row.id, "detected"),
          detail: message,
        });
        return true;
      });
    },

    async resolve(incidentId, message) {
      const now = clock.now();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(incidents)
          .set({ state: "resolved", resolvedAt: now })
          .where(and(eq(incidents.id, incidentId), isNull(incidents.resolvedAt)))
          .returning({ id: incidents.id });
        if (!row) return false;
        await tx.insert(incidentEvents).values({
          incidentId,
          ts: now,
          kind: "resolved",
          clientId: clientIdFor(incidentId, "resolved"),
          detail: message,
        });
        return true;
      });
    },

    async owedPosts() {
      const sent = db
        .select({ one: sql`1` })
        .from(sql`${incidentEvents} AS sent`)
        .where(sql`sent.client_id = ${incidentEvents.clientId} AND sent.kind = 'post_ok'`);
      const rows = await db
        .select()
        .from(incidentEvents)
        .where(and(inArray(incidentEvents.kind, ["detected", "resolved"]), notExists(sent)))
        .orderBy(asc(incidentEvents.ts), asc(incidentEvents.id));
      return rows.map((r) => ({
        incidentId: r.incidentId,
        kind: r.kind as PostableKind,
        ts: r.ts,
        clientId: r.clientId,
        text: r.detail,
      }));
    },

    async recordPostOk(post) {
      // The unique (client_id, kind) index makes a second success for one event a no-op.
      await logPost(post, "post_ok", "posted").onConflictDoNothing();
    },

    async recordPostFailed(post, reason) {
      await logPost(post, "post_failed", reason);
    },

    recentIncidents: (limit) =>
      db
        .select()
        .from(incidents)
        .orderBy(sql`${incidents.resolvedAt} IS NOT NULL`, desc(incidents.openedAt))
        .limit(limit),

    async lastPostOk() {
      const [row] = await db
        .select({ ts: incidentEvents.ts })
        .from(incidentEvents)
        .where(eq(incidentEvents.kind, "post_ok"))
        .orderBy(desc(incidentEvents.ts))
        .limit(1);
      return row?.ts ?? null;
    },
  };
}
