import { z } from "zod";
import { blankAsDefault, blankAsUnset } from "./lib/env-blank.js";

// Every var is one of the three cases in lib/env-blank.ts; a new one that is none
// of them is a bug.
const Env = z.object({
  // Default, so blank falls through to it.
  PORT: blankAsDefault(
    z
      .string()
      .regex(/^\d+$/, "must be digits only")
      // Digits only before coercion: Number() would accept "1e3", "0x10" and " 80 ".
      .transform(Number)
      .pipe(z.number().int().min(1).max(65535))
      .default(4015),
  ),
  // Required, deliberately bare: a blank DATABASE_URL must fail boot loudly, there
  // is no default that would not be a guess about where the data is.
  DATABASE_URL: z.url(),
  // Optional, no default. Raw strings here: lib/build-identity.ts decides what is
  // honest enough to report, so the rules live in one tested place.
  VERSION: blankAsUnset(z.string()),
  GIT_SHA: blankAsUnset(z.string()),
  // Optional, no default: unset means every /api request is refused (routes/auth.ts). The
  // literal "undefined" and "null" are refused at boot: they are what a JS template
  // interpolation of a missing value produces, and would otherwise be a guessable token.
  API_TOKEN: blankAsUnset(
    z.string().refine((v) => !["undefined", "null"].includes(v.trim().toLowerCase()), {
      message: 'must not be the literal "undefined" or "null"',
    }),
  ),
  // Optional, no default (SATL-19). A JSON array of {name, url|null} replacing the checked-in probe
  // targets; unparseable means the probe collector reports `unavailable`, not a boot failure.
  PROBE_TARGETS: blankAsUnset(z.string()),
  // Optional, no default (SATL-19): the Docker Engine API, a socket path or the http URL of a
  // GET-only proxy. Unset means the Docker collector reports `unavailable`.
  DOCKER_API_BASE: blankAsUnset(z.string()),
  // Optional: a pg_monitor-only role (SATL-23, created in SATL-15). Unset means the Postgres
  // collector reports unavailable. Never the app's own DATABASE_URL credential.
  PG_MONITOR_URL: blankAsUnset(z.url()),
});

export type Env = z.infer<typeof Env>;

/**
 * Parse an environment. Throws with every offending var named, so the process
 * dies at boot and not at the first request that needs the value. Takes its input
 * rather than reading `process.env`, and does nothing on import, so tests drive it
 * with no environment at all.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = Env.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `${i.path.join(".") || "(env)"}: ${i.message}`)
      .join("; ");
    throw new Error(`invalid environment: ${problems}`);
  }
  return result.data;
}
