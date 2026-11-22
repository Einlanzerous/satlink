import { ACTIVE_USERS_METRIC, ACTIVE_WINDOW_MINUTES } from "@satlink/shared";
import type { Env } from "../../../env.js";
import { clock } from "../../../store/types.js";
import type { CollectResult, Collector } from "../../types.js";
import { COLLECT_TIMEOUT_MS, readJson } from "./source.js";

export const LYCEUM_COLLECTOR = "active-users-lyceum";
/** The series subject: the service's own name, so the Service board finds it by that name. */
export const LYCEUM_SUBJECT = "lyceum";
const INTERVAL_MS = 60_000;
/** The window Lyceum must report; a changed window must not be presented as "last 15 min". */
const WINDOW_SECONDS = ACTIVE_WINDOW_MINUTES * 60;

export interface LyceumDeps {
  env: Pick<Env, "LYCEUM_URL" | "SATLINK_LYCEUM_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * `GET /admin/users/active` answers exactly `{active, window_seconds, asOf}` (SATL-31 rev 2): the
 * count is computed by Lyceum, so no member, email or last-seen time reaches Satlink.
 *
 * `window_seconds` must be 900: any other window is null (unreadable), because the series is
 * labelled "active in the last 15 minutes". `active: 0` is a real 0. Any other key set, a
 * non-integer or negative count, or a missing `asOf` is null, never a count.
 */
export function parseActive(body: unknown): number | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const keys = Object.keys(body).sort();
  if (
    keys.length !== 3 ||
    keys[0] !== "active" ||
    keys[1] !== "asOf" ||
    keys[2] !== "window_seconds"
  ) {
    return null;
  }
  const { active, window_seconds, asOf } = body as {
    active: unknown;
    window_seconds: unknown;
    asOf: unknown;
  };
  if (typeof asOf !== "string" || asOf === "") return null;
  if (window_seconds !== WINDOW_SECONDS) return null;
  if (typeof active !== "number" || !Number.isInteger(active) || active < 0) return null;
  return active;
}

export function createLyceumCollector(deps: LyceumDeps): Collector {
  return {
    name: LYCEUM_COLLECTOR,
    intervalMs: INTERVAL_MS,
    timeoutMs: COLLECT_TIMEOUT_MS,
    async collect({ signal }): Promise<CollectResult> {
      const got = await readJson({
        app: "Lyceum",
        urlVar: "LYCEUM_URL",
        tokenVar: "SATLINK_LYCEUM_TOKEN",
        url: deps.env.LYCEUM_URL,
        token: deps.env.SATLINK_LYCEUM_TOKEN,
        path: "/admin/users/active",
        // 503 is LYCEUM_AUTH off or the count query failing (database unreachable): either way there is no count.
        statusReasons: { 503: "Lyceum has no count (HTTP 503: auth off or database unreachable)" },
        doFetch: deps.fetch ?? fetch,
        signal,
      });
      if ("unavailable" in got) return got;
      const active = parseActive(got.body);
      if (active === null) {
        return { unavailable: "Lyceum's active-users count did not have the expected shape" };
      }
      return {
        samples: [
          {
            subject: LYCEUM_SUBJECT,
            metric: ACTIVE_USERS_METRIC.activeLast15m,
            ts: clock.now(),
            value: active,
          },
        ],
      };
    },
  };
}
