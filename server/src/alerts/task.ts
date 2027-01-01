// The alert tasks (SATL-39, SATL-40). Two of them, so that a slow or absent Catenary can never
// delay detection: the evaluator turns stored samples into incidents, and the poster sends what
// the incident log says is still owed. Neither is a collector (invariant 12), and they share
// nothing but the database.

import type { Task, TaskOutcome } from "../collector/scheduler.js";
import type { Env } from "../env.js";
import { clock } from "../store/types.js";
import { createCatenaryClient, type CatenaryClient } from "./catenary.js";
import {
  METRIC_OF,
  READINGS_OF,
  RESTART_LOOKBACK_MS,
  RESTART_SAMPLE_CAP,
  SAMPLES_NEEDED,
  WATCHED,
  downMessage,
  judge,
  recoveredMessage,
  type Watched,
} from "./judge.js";
import {
  FEATURES,
  FEATURE_SIGNAL_PREFIX,
  clearedMessage,
  closedMessage,
  featureMetricOf,
  featureSignal,
  featureSubject,
  judgeFeature,
  warningMessage,
  warningParts,
  type FeatureEntry,
} from "./features.js";
import { GAVE_UP, type AlertStore, type Incident, type OwedPost } from "./store.js";

export const EVALUATE_TASK = "alerts-evaluate";
export const POST_TASK = "alerts-post";
const EVALUATE_INTERVAL_MS = 60_000;
const POST_INTERVAL_MS = 30_000;
const EVALUATE_TIMEOUT_MS = 30_000;
// A box-wide fault with a hung Catenary can outlast this; what was not sent stays owed.
const POST_TIMEOUT_MS = 60_000;

export type AlertEnv = Pick<
  Env,
  "CATENARY_URL" | "SATLINK_CATENARY_BOT_TOKEN" | "CATENARY_ALERT_HANDLE"
>;

export interface EvaluateDeps {
  store: AlertStore;
  watched?: readonly Watched[];
  /** The optional features judged as warnings (SATL-200); defaults to `features.json`. */
  features?: readonly FeatureEntry[];
}

/**
 * Every 60 s: judge each watched subject from its newest samples and open or resolve its incident.
 * The streak is read from stored sample timestamps, so a restart forgets nothing, and the open
 * incident row is the only memory: running it twice over the same samples changes nothing.
 */
export function createEvaluateTask(deps: EvaluateDeps): Task {
  const { store } = deps;
  const watched = deps.watched ?? WATCHED;
  const features = deps.features ?? FEATURES;

  return {
    name: EVALUATE_TASK,
    kind: "maintenance",
    intervalMs: EVALUATE_INTERVAL_MS,
    timeoutMs: EVALUATE_TIMEOUT_MS,
    holdSlotUntilSettled: true,
    async run(signal): Promise<TaskOutcome> {
      const open = new Map((await store.openIncidents()).map((i) => [i.subject, i]));
      // One read for every subject. It throws when the database does: a failed read is never "no
      // RECOVERED", which would let restarts from before one count again.
      const lookbackFrom = new Date(clock.now().getTime() - RESTART_LOOKBACK_MS);
      const resolved = await store.lastResolved(lookbackFrom);
      let changed = 0;
      for (const w of watched) {
        signal.throwIfAborted();
        const readings = await Promise.all(
          w.sources
            .flatMap((s) => READINGS_OF[s])
            .map(async (source) => ({
              source,
              samples:
                source === "restarts"
                  ? await store.newestSamples(
                      w.subject,
                      METRIC_OF[source],
                      RESTART_SAMPLE_CAP,
                      lookbackFrom,
                    )
                  : await store.newestSamples(w.subject, METRIC_OF[source], SAMPLES_NEEDED),
            })),
        );
        const incident = open.get(w.subject);
        const verdict = judge(readings, clock.now(), {
          openSignal: incident?.signal ?? null,
          resolvedAt: resolved.get(w.subject) ?? null,
        });
        if (verdict.kind === "down" && !incident) {
          const message = downMessage(w, verdict.since, verdict.detail);
          if (
            await store.open({
              subject: w.subject,
              signal: verdict.source,
              since: verdict.since,
              message,
            })
          ) {
            changed += 1;
          }
        } else if (verdict.kind === "up" && incident) {
          const message = recoveredMessage(w, incident.openedAt, verdict.since);
          if (await store.resolve(incident.id, message)) changed += 1;
        }
      }
      changed += await evaluateFeatures(store, features, open, signal);
      return { status: "ok", samplesWritten: 0, note: `${changed} changed` };
    },
  };
}

/**
 * Warnings (SATL-200): each listed feature has its own subject and its own incident, judged from
 * its own samples with the outage thresholds. A gap, a stale sample or a build that does not say
 * is unknown and changes nothing, so a missing field never resolves a warning. An open warning
 * whose entry has left the list is closed as retired, not as fixed: the list is the only way to
 * retire one (no route writes, invariant 11, and the event log is append-only).
 */
async function evaluateFeatures(
  store: AlertStore,
  features: readonly FeatureEntry[],
  open: ReadonlyMap<string, Incident>,
  abort: AbortSignal,
): Promise<number> {
  let changed = 0;
  const listed = new Set(features.map(featureSubject));
  for (const incident of open.values()) {
    if (!incident.signal.startsWith(FEATURE_SIGNAL_PREFIX) || listed.has(incident.subject))
      continue;
    abort.throwIfAborted();
    const { service, feature } = warningParts(incident.subject, incident.signal);
    if (await store.resolve(incident.id, closedMessage(service, feature))) changed += 1;
  }
  for (const e of features) {
    abort.throwIfAborted();
    const newest = await store.newestSamples(e.service, featureMetricOf(e), SAMPLES_NEEDED);
    // One sample is one timestamp, however many times it is read.
    const distinct = newest.filter(
      (s, i) => i === 0 || s.ts.getTime() !== newest[i - 1]!.ts.getTime(),
    );
    const verdict = judgeFeature(distinct, clock.now());
    const incident = open.get(featureSubject(e));
    if (verdict.kind === "down" && !incident) {
      const message = warningMessage(e, verdict.since, distinct[0]!.labels);
      if (
        await store.open({
          subject: featureSubject(e),
          signal: featureSignal(e),
          since: verdict.since,
          message,
        })
      ) {
        changed += 1;
      }
    } else if (verdict.kind === "up" && incident) {
      if (await store.resolve(incident.id, clearedMessage(e, incident.openedAt, verdict.since))) {
        changed += 1;
      }
    }
  }
  return changed;
}

export interface PostDeps {
  env: AlertEnv;
  store: AlertStore;
  /** Injectable so tests never touch the network. */
  client?: CatenaryClient;
}

/** An event older than this that Catenary still has not taken is recorded as failed for good. */
export const RETRY_WINDOW_MS = 24 * 3_600_000;
/** The gap after the first failure; it doubles per failure up to `MAX_BACKOFF_MS`. */
const BASE_BACKOFF_MS = POST_INTERVAL_MS;
const MAX_BACKOFF_MS = 15 * 60_000;

/** How long to leave an event alone after its `failures`-th failure: keeps a day of outage to ~100 rows. */
export function backoffMs(failures: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);
}

/**
 * A failure that says nothing about the one event: Catenary did not answer, is erroring, is
 * limiting us or refuses our token. The rest of the tick would fail the same way and each try can
 * take its full timeout, so the tick ends.
 */
function failsEverything(status: number | undefined): boolean {
  return status === undefined || status >= 500 || [401, 403, 408, 429].includes(status);
}

/**
 * Every 30 s: send each event that has no successful post, oldest first, with its stored
 * `client_id`, and record every attempt as `post_ok` or `post_failed`. A failed event is tried
 * again after a growing gap, with the same `client_id` (so Catenary adds no second message), for
 * 24 hours from the event; then a final `post_failed` ends it. Within one incident, the
 * recovery never overtakes its own failure. Unconfigured, it sends nothing and says why; the
 * events stay owed, so what is still owed (and under 24 h old) when Catenary is wired up posts then.
 */
export function createPostTask(deps: PostDeps): Task {
  const { env, store } = deps;

  return {
    name: POST_TASK,
    kind: "maintenance",
    intervalMs: POST_INTERVAL_MS,
    timeoutMs: POST_TIMEOUT_MS,
    holdSlotUntilSettled: true,
    async run(signal): Promise<TaskOutcome> {
      const {
        CATENARY_URL: url,
        SATLINK_CATENARY_BOT_TOKEN: token,
        CATENARY_ALERT_HANDLE: handle,
      } = env;
      if (!url) return { status: "unavailable", reason: "CATENARY_URL is not set" };
      if (!token) return { status: "unavailable", reason: "SATLINK_CATENARY_BOT_TOKEN is not set" };
      if (!handle) return { status: "unavailable", reason: "CATENARY_ALERT_HANDLE is not set" };

      const now = clock.now().getTime();
      let gaveUp = 0;
      const live: OwedPost[] = [];
      for (const post of await store.owedPosts()) {
        if (now - post.ts.getTime() > RETRY_WINDOW_MS) {
          await store.recordPostFailed(post, GAVE_UP);
          gaveUp += 1;
        } else live.push(post);
      }
      // An event waits for the earlier ones of its incident, whatever the reason they wait.
      const blocked = new Set<string>();
      const due: OwedPost[] = [];
      for (const post of live) {
        const wait =
          post.lastFailedAt === null
            ? 0
            : post.lastFailedAt.getTime() + backoffMs(post.failures) - now;
        if (wait > 0 || blocked.has(post.incidentId)) blocked.add(post.incidentId);
        else due.push(post);
      }
      const gave = gaveUp > 0 ? `${gaveUp} given up` : null;
      if (due.length === 0) {
        return { status: "ok", samplesWritten: 0, ...(gave ? { note: gave } : {}) };
      }
      const client = deps.client ?? createCatenaryClient({ url, token });

      signal.throwIfAborted();
      const conversation = await client.openDirect(handle, signal);
      if (!conversation.ok) {
        for (const post of due) await store.recordPostFailed(post, conversation.reason);
        throw new Error(conversation.reason);
      }

      let posted = 0;
      let failure: string | null = null;
      for (const post of due) {
        signal.throwIfAborted();
        // Its predecessor in this incident failed this tick: keep the order.
        if (blocked.has(post.incidentId)) continue;
        // Read now, not with the owed posts: this run may have just sent the DOWN it answers.
        const replyTo =
          post.kind === "resolved" ? await store.downMessageId(post.incidentId) : null;
        const sent = await client.send(
          conversation.value,
          post.clientId,
          post.text,
          replyTo,
          signal,
        );
        if (sent.ok) {
          await store.recordPostOk(post, sent.value, conversation.value);
          posted += 1;
          continue;
        }
        await store.recordPostFailed(post, sent.reason);
        failure = sent.reason;
        blocked.add(post.incidentId);
        if (failsEverything(sent.status)) break;
      }
      // The failed events stay owed: they are tried again, with the same client_id, after a gap.
      if (failure !== null) throw new Error(`${due.length - posted} not posted: ${failure}`);
      return {
        status: "ok",
        samplesWritten: 0,
        note: `${posted} posted${gave ? `, ${gave}` : ""}`,
      };
    },
  };
}
