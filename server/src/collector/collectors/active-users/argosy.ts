import { ACTIVE_USERS_METRIC } from "@satlink/shared";
import type { Env } from "../../../env.js";
import { clock } from "../../../store/types.js";
import type { CollectResult, Collector } from "../../types.js";
import { COLLECT_TIMEOUT_MS, readJson } from "./source.js";

export const ARGOSY_COLLECTOR = "active-users-argosy";
/** The series subject: the service's own name, so the Service board finds it by that name. */
export const ARGOSY_SUBJECT = "argosy";
const INTERVAL_MS = 60_000;

export interface ArgosyDeps {
  env: Pick<Env, "ARGOSY_URL" | "SATLINK_ARGOSY_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * `GET /api/v1/sessions/summary` answers exactly `{watchingNow, asOf}` (SATL-31 rev 2): a count
 * across all accounts, computed by Argosy, so no session, user or device id ever reaches Satlink.
 *
 * `watchingNow: 0` is a real 0: the app answered and nobody is watching. Anything that is not
 * exactly these two keys, with a non-negative integer count and a string `asOf`, is null
 * (unreadable), never a count: a renamed field would otherwise read as "nobody is watching".
 */
export function parseWatchingNow(body: unknown): number | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "asOf" || keys[1] !== "watchingNow") return null;
  const { watchingNow, asOf } = body as { watchingNow: unknown; asOf: unknown };
  if (typeof asOf !== "string" || asOf === "") return null;
  if (typeof watchingNow !== "number" || !Number.isInteger(watchingNow) || watchingNow < 0) {
    return null;
  }
  return watchingNow;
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
        path: "/api/v1/sessions/summary",
        // The route is registered only when Argosy has a presence registry, so a 404 is "no count exists".
        statusReasons: { 404: "Argosy has no presence registry (HTTP 404)" },
        doFetch: deps.fetch ?? fetch,
        signal,
      });
      if ("unavailable" in got) return got;
      const watching = parseWatchingNow(got.body);
      if (watching === null) {
        return { unavailable: "Argosy's summary did not have the expected shape" };
      }
      return {
        samples: [
          {
            subject: ARGOSY_SUBJECT,
            metric: ACTIVE_USERS_METRIC.watchingNow,
            ts: clock.now(),
            value: watching,
          },
        ],
      };
    },
  };
}
