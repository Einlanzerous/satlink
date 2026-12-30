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
  SAMPLES_NEEDED,
  WATCHED,
  downMessage,
  judge,
  recoveredMessage,
  type Watched,
} from "./judge.js";
import type { AlertStore } from "./store.js";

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
}

/**
 * Every 60 s: judge each watched subject from its newest samples and open or resolve its incident.
 * The streak is read from stored sample timestamps, so a restart forgets nothing, and the open
 * incident row is the only memory: running it twice over the same samples changes nothing.
 */
export function createEvaluateTask(deps: EvaluateDeps): Task {
  const { store } = deps;
  const watched = deps.watched ?? WATCHED;

  return {
    name: EVALUATE_TASK,
    kind: "maintenance",
    intervalMs: EVALUATE_INTERVAL_MS,
    timeoutMs: EVALUATE_TIMEOUT_MS,
    holdSlotUntilSettled: true,
    async run(signal): Promise<TaskOutcome> {
      const open = new Map((await store.openIncidents()).map((i) => [i.subject, i]));
      let changed = 0;
      for (const w of watched) {
        signal.throwIfAborted();
        const readings = await Promise.all(
          w.sources
            .flatMap((s) => READINGS_OF[s])
            .map(async (source) => ({
              source,
              samples: await store.newestSamples(w.subject, METRIC_OF[source], SAMPLES_NEEDED),
            })),
        );
        const verdict = judge(readings, clock.now());
        const incident = open.get(w.subject);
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
      return { status: "ok", samplesWritten: 0, note: `${changed} changed` };
    },
  };
}

export interface PostDeps {
  env: AlertEnv;
  store: AlertStore;
  /** Injectable so tests never touch the network. */
  client?: CatenaryClient;
}

/**
 * Every 30 s: send each event that has no successful post, oldest first, with its stored
 * `client_id`, and record the result. Unconfigured, it sends nothing and says why; the events
 * stay owed, so what is still owed when Catenary is wired up posts then.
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

      const owed = await store.owedPosts();
      if (owed.length === 0) return { status: "ok", samplesWritten: 0 };
      const client = deps.client ?? createCatenaryClient({ url, token });

      signal.throwIfAborted();
      const conversation = await client.openDirect(handle, signal);
      if (!conversation.ok) {
        await store.recordPostFailed(owed[0]!, conversation.reason);
        throw new Error(conversation.reason);
      }

      let posted = 0;
      for (const post of owed) {
        signal.throwIfAborted();
        const sent = await client.send(conversation.value, post.clientId, post.text, signal);
        if (!sent.ok) {
          await store.recordPostFailed(post, sent.reason);
          // The event stays owed, so the next tick sends it again with the same client_id.
          throw new Error(`${owed.length - posted} not posted: ${sent.reason}`);
        }
        await store.recordPostOk(post);
        posted += 1;
      }
      return { status: "ok", samplesWritten: 0, note: `${posted} posted` };
    },
  };
}
