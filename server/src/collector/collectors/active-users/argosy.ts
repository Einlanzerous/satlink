import { ACTIVE_USERS_METRIC } from "@satlink/shared";
import type { Env } from "../../../env.js";
import { clock } from "../../../store/types.js";
import type { CollectResult, Collector } from "../../types.js";
import { COLLECT_TIMEOUT_MS, readJson } from "./source.js";

export const ARGOSY_COLLECTOR = "active-users-argosy";
/** The series subject: the service's own name, so the Service board finds it by that name. */
export const ARGOSY_SUBJECT = "argosy";
const INTERVAL_MS = 60_000;

/** Argosy's registry state of a session that is playing (internal/presence). Anything else is not counted. */
const PLAYING = "playing";

export interface ArgosyDeps {
  env: Pick<Env, "ARGOSY_URL" | "SATLINK_ARGOSY_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * `GET /api/v1/sessions` answers a bare JSON array of `PlaybackSession` (argosy
 * internal/library/sessions.go). "Watching now" is the sessions whose `state` is `playing`. A
 * session is one (user, device, item), so this counts sessions, not distinct people.
 *
 * An empty array is a real 0: the app answered and nothing is playing. Anything that is not an
 * array of objects each carrying a string `state` is null (unreadable), never a count: a renamed
 * field would otherwise read as "nobody is watching". Only `state` is read; the user, device and
 * item ids in the body are never kept.
 */
export function countPlaying(body: unknown): number | null {
  if (!Array.isArray(body)) return null;
  let playing = 0;
  for (const s of body as unknown[]) {
    if (typeof s !== "object" || s === null) return null;
    const state = (s as { state?: unknown }).state;
    if (typeof state !== "string") return null;
    if (state === PLAYING) playing += 1;
  }
  return playing;
}

export function createArgosyCollector(deps: ArgosyDeps): Collector {
  return {
    name: ARGOSY_COLLECTOR,
    intervalMs: INTERVAL_MS,
    timeoutMs: COLLECT_TIMEOUT_MS,
    async collect({ signal }): Promise<CollectResult> {
      const got = await readJson({
        app: "Argosy",
        urlVar: "ARGOSY_URL",
        tokenVar: "SATLINK_ARGOSY_TOKEN",
        url: deps.env.ARGOSY_URL,
        token: deps.env.SATLINK_ARGOSY_TOKEN,
        path: "/api/v1/sessions",
        doFetch: deps.fetch ?? fetch,
        signal,
      });
      if ("unavailable" in got) return got;
      const playing = countPlaying(got.body);
      if (playing === null) {
        return { unavailable: "Argosy's session list did not have the expected shape" };
      }
      return {
        samples: [
          {
            subject: ARGOSY_SUBJECT,
            metric: ACTIVE_USERS_METRIC.watchingNow,
            ts: clock.now(),
            value: playing,
          },
        ],
      };
    },
  };
}
