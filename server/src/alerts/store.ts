// The incident log (SATL-40): an incident row per outage and an append-only event log of what
// happened to it, including every attempt to post it to Catenary. All timestamps are the store
// clock, never a caller's, and opening or resolving writes the incident and its event together.

import { createHash } from "node:crypto";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  max,
  notExists,
  or,
  sql,
} from "drizzle-orm";

import { incidentEvents, incidents, samples, type IncidentState } from "../schema.js";
import { clock, type Db } from "../store/types.js";
import { FEATURE_SIGNAL_PREFIX, RETIRED_PREFIX } from "./features.js";
import type { JudgedSample } from "./judge.js";

export interface Incident {
  id: string;
  subject: string;
  signal: string;
  state: IncidentState;
  openedAt: Date;
  resolvedAt: Date | null;
}

export interface OutageSpanRow {
  openedAt: Date;
  resolvedAt: Date | null;
}

export type IncidentGroup = "outages" | "warnings";
export interface OpenGroups {
  outages: Incident[];
  warnings: Incident[];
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
  /** Failed attempts so far, and when the last one was. */
  failures: number;
  lastFailedAt: Date | null;
}

/**
 * The `post_failed` detail that ends the retries of an event (SATL-184): once recorded, the event
 * is no longer owed. It is the one failure detail that is not an attempt's own reason.
 */
export const GAVE_UP = "gave up: not delivered within the retry window";

export interface AlertStore {
  /** Newest first; with `since`, only samples at or after it (a bounded read for a series that needs a lookback). */
  newestSamples(
    subject: string,
    metric: string,
    limit: number,
    since?: Date,
  ): Promise<JudgedSample[]>;
  /**
   * The newest `resolved_at` per subject among incidents resolved at or after `since` (SATL-196).
   * Open incidents and older ones are left out: the restart reading counts only restarts after a
   * subject's RECOVERED and looks back no further than `since`. A warning's subject
   * (`<service>/<feature>`) is its own key. A failed read throws; it is never "no RECOVERED".
   */
  lastResolved(since: Date): Promise<Map<string, Date>>;
  /** The unresolved incidents, at most one per subject; outages and warnings together. */
  openIncidents(): Promise<Incident[]>;
  /**
   * The unresolved incidents split by kind (SATL-200): a warning is an incident whose signal starts
   * with `feature:` (a service that is up, with an optional feature reporting a problem), an outage is
   * any other. The open-alerts count is the outages only; warnings are listed apart.
   */
  openIncidentGroups(): Promise<OpenGroups>;
  /**
   * Opens an incident and writes its `detected` event in one transaction. False when the subject
   * already has an open one (nothing is written then).
   */
  open(input: {
    subject: string;
    signal: string;
    /** When the failure began, by its first bad sample: the incident's `opened_at`. */
    since: Date;
    message: string;
  }): Promise<boolean>;
  /** Resolves the incident and writes its `resolved` event. False when it was not open. */
  resolve(incidentId: string, message: string): Promise<boolean>;
  /** `detected` and `resolved` events with neither a `post_ok` nor a give-up, oldest first. */
  owedPosts(): Promise<OwedPost[]>;
  /**
   * `messageId` is Catenary's id for the message, or null when its answer carried none.
   * `conversationId` is the direct conversation it went to (SATL-221), kept so the page can link to the thread.
   */
  recordPostOk(post: OwedPost, messageId: string | null, conversationId: string): Promise<void>;
  /**
   * The Catenary id of an incident's posted `detected` event, or null when it has none: still
   * owed, given up, posted before ids were kept, or answered without one. Read at the moment a
   * recovery is sent, never with `owedPosts`: a DOWN and its recovery can be owed in one run, and
   * the id does not exist until the DOWN has been sent.
   */
  downMessageId(incidentId: string): Promise<string | null>;
  recordPostFailed(post: OwedPost, reason: string): Promise<void>;
  /**
   * Open incidents first, then the most recently opened others (for the Alerts page, SATL-185), of
   * one group: `outages` (the default) or `warnings`. Never both, so a warning is never drawn as an outage.
   */
  recentIncidents(limit: number, group?: IncidentGroup): Promise<Incident[]>;
  /**
   * The outages (never warnings) open at any time since `since`, newest first: still open, or
   * resolved at or after it. For the Alerts page's last-7-days figures (SATL-215).
   */
  outageSpansSince(since: Date, limit: number): Promise<OutageSpanRow[]>;
  /** The newest successful post, or null when none ever got through. */
  lastPostOk(): Promise<Date | null>;
  /** What happened to these incidents and to each message about them (the Alerts page). */
  eventLog(incidentIds: readonly string[]): Promise<EventLog>;
}

/** An incident's `detected` and `resolved` events, each with the outcome of posting it. */
export interface LoggedEvent {
  incidentId: string;
  kind: PostableKind;
  ts: Date;
  text: string;
  /** The newest `post_ok` for it, or null. */
  postedAt: Date | null;
  /** The conversation the newest `post_ok` went to; null when unposted or posted before SATL-221. */
  conversationId: string | null;
  failures: number;
  lastFailedAt: Date | null;
  /** The retries ended (`GAVE_UP`) at this time, or null. */
  gaveUpAt: Date | null;
  /**
   * A `resolved` event of a warning whose watch was retired: closed, not confirmed fixed. A reader
   * (a time-to-resolve figure, the page) must not count it as a recovery.
   */
  retired: boolean;
}
export type EventLog = LoggedEvent[];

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

const isWarning = sql`starts_with(${incidents.signal}, ${FEATURE_SIGNAL_PREFIX})`;
const inGroup = (group: IncidentGroup) =>
  group === "warnings" ? isWarning : sql`NOT ${isWarning}`;

export function dbAlertStore(db: Db): AlertStore {
  const logPost = (
    post: OwedPost,
    kind: "post_ok" | "post_failed",
    detail: string,
    messageId: string | null = null,
    conversationId: string | null = null,
  ) =>
    db.insert(incidentEvents).values({
      incidentId: post.incidentId,
      ts: clock.now(),
      kind,
      clientId: post.clientId,
      detail,
      messageId,
      conversationId,
    });

  return {
    newestSamples: (subject, metric, limit, since) =>
      db
        .select({ ts: samples.ts, value: samples.value, labels: samples.labels })
        .from(samples)
        .where(
          and(
            eq(samples.subject, subject),
            eq(samples.metric, metric),
            since ? gte(samples.ts, since) : undefined,
          ),
        )
        .orderBy(desc(samples.ts))
        .limit(limit),

    async lastResolved(since) {
      const rows = await db
        .select({ subject: incidents.subject, at: max(incidents.resolvedAt) })
        .from(incidents)
        .where(gte(incidents.resolvedAt, since))
        .groupBy(incidents.subject);
      const out = new Map<string, Date>();
      for (const r of rows) if (r.at) out.set(r.subject, r.at);
      return out;
    },

    openIncidents: () => db.select().from(incidents).where(isNull(incidents.resolvedAt)),

    async openIncidentGroups() {
      const rows = await db.select().from(incidents).where(isNull(incidents.resolvedAt));
      return {
        outages: rows.filter((r) => !r.signal.startsWith(FEATURE_SIGNAL_PREFIX)),
        warnings: rows.filter((r) => r.signal.startsWith(FEATURE_SIGNAL_PREFIX)),
      };
    },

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
      // Same client_id as the event: `post_ok` and `post_failed` rows are about it.
      const about = (kind: string, extra = sql``) =>
        db
          .select({ one: sql`1` })
          .from(sql`${incidentEvents} AS p`)
          .where(sql`p.client_id = ${incidentEvents.clientId} AND p.kind = ${kind} ${extra}`);
      const rows = await db
        .select()
        .from(incidentEvents)
        .where(
          and(
            inArray(incidentEvents.kind, ["detected", "resolved"]),
            notExists(about("post_ok")),
            notExists(about("post_failed", sql`AND p.detail = ${GAVE_UP}`)),
          ),
        )
        .orderBy(asc(incidentEvents.ts), asc(incidentEvents.id));
      if (rows.length === 0) return [];
      const failed = await db
        .select({
          clientId: incidentEvents.clientId,
          n: count(),
          last: max(incidentEvents.ts),
        })
        .from(incidentEvents)
        .where(
          and(
            eq(incidentEvents.kind, "post_failed"),
            inArray(
              incidentEvents.clientId,
              rows.map((r) => r.clientId),
            ),
          ),
        )
        .groupBy(incidentEvents.clientId);
      const stats = new Map(failed.map((f) => [f.clientId, f]));
      return rows.map((r) => ({
        incidentId: r.incidentId,
        kind: r.kind as PostableKind,
        ts: r.ts,
        clientId: r.clientId,
        text: r.detail,
        failures: Number(stats.get(r.clientId)?.n ?? 0),
        lastFailedAt: stats.get(r.clientId)?.last ?? null,
      }));
    },

    async recordPostOk(post, messageId, conversationId) {
      // The unique (client_id, kind) index makes a second success for one event a no-op.
      await logPost(post, "post_ok", "posted", messageId, conversationId).onConflictDoNothing();
    },

    async downMessageId(incidentId) {
      const [row] = await db
        .select({ messageId: incidentEvents.messageId })
        .from(incidentEvents)
        .where(
          and(
            eq(incidentEvents.incidentId, incidentId),
            eq(incidentEvents.kind, "post_ok"),
            eq(incidentEvents.clientId, clientIdFor(incidentId, "detected")),
          ),
        )
        .limit(1);
      return row?.messageId ?? null;
    },

    async recordPostFailed(post, reason) {
      await logPost(post, "post_failed", reason);
    },

    recentIncidents: (limit, group = "outages") =>
      db
        .select()
        .from(incidents)
        .where(inGroup(group))
        .orderBy(sql`${incidents.resolvedAt} IS NOT NULL`, desc(incidents.openedAt))
        .limit(limit),

    async eventLog(incidentIds) {
      if (incidentIds.length === 0) return [];
      const events = await db
        .select()
        .from(incidentEvents)
        .where(
          and(
            inArray(incidentEvents.incidentId, [...incidentIds]),
            inArray(incidentEvents.kind, ["detected", "resolved"]),
          ),
        )
        .orderBy(asc(incidentEvents.ts), asc(incidentEvents.id));
      // Aggregated in the database: a day of retries is about 100 rows per event.
      const posts = await db
        .select({
          clientId: incidentEvents.clientId,
          kind: incidentEvents.kind,
          detail: sql<boolean>`bool_or(${incidentEvents.detail} = ${GAVE_UP})`,
          n: count(),
          last: max(incidentEvents.ts),
          // One success per client_id (unique index), so the max is that one row's value.
          conversation: sql<string | null>`max(${incidentEvents.conversationId}::text)`,
        })
        .from(incidentEvents)
        .where(
          and(
            inArray(incidentEvents.incidentId, [...incidentIds]),
            inArray(incidentEvents.kind, ["post_ok", "post_failed"]),
          ),
        )
        .groupBy(incidentEvents.clientId, incidentEvents.kind);
      const ok = new Map<string, { at: Date; conversation: string | null }>();
      const failed = new Map<string, { n: number; last: Date | null; gaveUp: boolean }>();
      for (const p of posts) {
        if (p.kind === "post_ok") {
          if (p.last) ok.set(p.clientId, { at: p.last, conversation: p.conversation });
        } else {
          failed.set(p.clientId, { n: Number(p.n), last: p.last, gaveUp: p.detail });
        }
      }
      return events.map((e) => {
        const f = failed.get(e.clientId);
        return {
          incidentId: e.incidentId,
          kind: e.kind as PostableKind,
          ts: e.ts,
          text: e.detail,
          postedAt: ok.get(e.clientId)?.at ?? null,
          conversationId: ok.get(e.clientId)?.conversation ?? null,
          // A give-up row is the end of the retries, not a failed attempt.
          failures: f ? Math.max(0, f.n - (f.gaveUp ? 1 : 0)) : 0,
          lastFailedAt: f?.last ?? null,
          gaveUpAt: f?.gaveUp ? f.last : null,
          retired: e.kind === "resolved" && e.detail.startsWith(RETIRED_PREFIX),
        };
      });
    },

    outageSpansSince: (since, limit) =>
      db
        .select({ openedAt: incidents.openedAt, resolvedAt: incidents.resolvedAt })
        .from(incidents)
        .where(
          and(
            inGroup("outages"),
            or(isNull(incidents.resolvedAt), gte(incidents.resolvedAt, since)),
          ),
        )
        .orderBy(desc(incidents.openedAt))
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
