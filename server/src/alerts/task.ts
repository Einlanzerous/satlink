// The alert sink (SATL-39): turn state changes of the watched services into one Catenary post each.
// A task of its own, so a slow or absent Catenary touches no collector (invariant 12).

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
import type { AlertState, AlertStore } from "./store.js";

export const ALERTS_TASK = "alerts";
const INTERVAL_MS = 30_000;
// A box-wide fault with a hung Catenary can outlast this; what was not sent stays owed.
const TIMEOUT_MS = 60_000;

export type AlertEnv = Pick<
  Env,
  "CATENARY_URL" | "SATLINK_CATENARY_BOT_TOKEN" | "CATENARY_ALERT_HANDLE"
>;

export interface AlertTaskDeps {
  env: AlertEnv;
  store: AlertStore;
  /** Injectable so tests never touch the network. */
  client?: CatenaryClient;
  watched?: readonly Watched[];
  newId?: () => string;
}

export function createAlertTask(deps: AlertTaskDeps): Task {
  const { env, store } = deps;
  const watched = deps.watched ?? WATCHED;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  /** The row after this tick's verdict: a new one only when the state changed. */
  async function advance(w: Watched, row: AlertState | undefined): Promise<AlertState | undefined> {
    const readings = await Promise.all(
      w.sources
        .flatMap((s) => READINGS_OF[s])
        .map(async (source) => ({
          source,
          samples: await store.newestSamples(w.subject, METRIC_OF[source], SAMPLES_NEEDED),
        })),
    );
    const verdict = judge(readings, clock.now());
    let next: Omit<AlertState, "postedAt" | "clientId" | "subject"> | null = null;
    if (verdict.kind === "down" && !row?.down) {
      const message = downMessage(w, verdict.since, verdict.detail);
      next = { down: true, since: verdict.since, message };
    } else if (verdict.kind === "up" && row?.down) {
      const message = recoveredMessage(w, row.since, verdict.since);
      next = { down: false, since: verdict.since, message };
    }
    if (next === null) return row;
    const state = { subject: w.subject, clientId: newId(), ...next };
    await store.save(state);
    return { ...state, postedAt: null };
  }

  return {
    name: ALERTS_TASK,
    kind: "maintenance",
    intervalMs: INTERVAL_MS,
    timeoutMs: TIMEOUT_MS,
    holdSlotUntilSettled: true,
    async run(signal): Promise<TaskOutcome> {
      const {
        CATENARY_URL: url,
        SATLINK_CATENARY_BOT_TOKEN: token,
        CATENARY_ALERT_HANDLE: handle,
      } = env;
      // Nothing is tracked while unconfigured, so what is down on the day it is wired up posts then.
      if (!url) return { status: "unavailable", reason: "CATENARY_URL is not set" };
      if (!token) return { status: "unavailable", reason: "SATLINK_CATENARY_BOT_TOKEN is not set" };
      if (!handle) return { status: "unavailable", reason: "CATENARY_ALERT_HANDLE is not set" };
      const client = deps.client ?? createCatenaryClient({ url, token });

      const rows = new Map((await store.states()).map((r) => [r.subject, r]));
      const owed: AlertState[] = [];
      for (const w of watched) {
        signal.throwIfAborted();
        const row = await advance(w, rows.get(w.subject));
        if (row && row.postedAt === null) owed.push(row);
      }
      if (owed.length === 0) return { status: "ok", samplesWritten: 0 };

      signal.throwIfAborted();
      const conversation = await client.openDirect(handle, signal);
      if (!conversation.ok) throw new Error(conversation.reason);

      let posted = 0;
      let failure: string | null = null;
      for (const row of owed) {
        signal.throwIfAborted();
        const sent = await client.send(conversation.value, row.clientId, row.message, signal);
        if (!sent.ok) {
          failure = sent.reason;
          continue;
        }
        await store.markPosted(row.subject, row.clientId);
        posted += 1;
      }
      // The rows stay owed, so the next tick sends them again with the same client_id.
      if (failure !== null) throw new Error(`${owed.length - posted} not posted: ${failure}`);
      return { status: "ok", samplesWritten: 0, note: `${posted} posted` };
    },
  };
}
