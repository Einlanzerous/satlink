import { ACTIVE_USERS_METRIC, ACTIVE_WINDOW_MINUTES } from "@satlink/shared";
import type { Env } from "../../../env.js";
import { clock } from "../../../store/types.js";
import type { CollectResult, Collector } from "../../types.js";
import { COLLECT_TIMEOUT_MS, readJson } from "./source.js";

export const LYCEUM_COLLECTOR = "active-users-lyceum";
/** The series subject: the service's own name, so the Service board finds it by that name. */
export const LYCEUM_SUBJECT = "lyceum";
const INTERVAL_MS = 60_000;
const WINDOW_MS = ACTIVE_WINDOW_MINUTES * 60_000;
/**
 * A last-seen this far ahead of the store clock is a skewed clock on one side, and counting it
 * would claim activity nobody can vouch for; the run is unreadable instead. Small drift is normal.
 */
const FUTURE_TOLERANCE_MS = 5 * 60_000;

export interface LyceumDeps {
  env: Pick<Env, "LYCEUM_URL" | "SATLINK_LYCEUM_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * `GET /admin/users` answers a bare JSON array of members, each with `last_seen_at` (RFC 3339, or
 * null for a member who never signed in; lyceum internal/api/session.go memberJSON). The `admin:read`
 * credential returns a projection WITHOUT email addresses (SATL-31), so nothing here reads email,
 * display name or id: the one field read is `last_seen_at`, and nothing else is kept.
 *
 * Active is a last-seen within 15 minutes of `now`, which the caller takes from the store clock. A
 * null last-seen is a real "not active"; a MISSING `last_seen_at` key, or one that is neither null
 * nor a parseable timestamp, makes the whole list unreadable (null), because a renamed field would
 * otherwise read as "everyone is idle". An empty list is a real 0 (a household with no members).
 */
export function countActive(body: unknown, now: Date): number | null {
  if (!Array.isArray(body)) return null;
  let active = 0;
  for (const m of body as unknown[]) {
    if (typeof m !== "object" || m === null || !("last_seen_at" in m)) return null;
    const seen = (m as { last_seen_at: unknown }).last_seen_at;
    if (seen === null) continue;
    if (typeof seen !== "string") return null;
    const at = Date.parse(seen);
    if (!Number.isFinite(at)) return null;
    const age = now.getTime() - at;
    if (age < -FUTURE_TOLERANCE_MS) return null;
    if (age <= WINDOW_MS) active += 1;
  }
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
        path: "/admin/users",
        doFetch: deps.fetch ?? fetch,
        signal,
      });
      if ("unavailable" in got) return got;
      // One reading of the store clock: the window and the sample's time are the same instant.
      const now = clock.now();
      const active = countActive(got.body, now);
      if (active === null) {
        return { unavailable: "Lyceum's member list did not have the expected shape" };
      }
      return {
        samples: [
          {
            subject: LYCEUM_SUBJECT,
            metric: ACTIVE_USERS_METRIC.activeLast15m,
            ts: now,
            value: active,
          },
        ],
      };
    },
  };
}
