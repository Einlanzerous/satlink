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
  // Optional, no default: the Traefik access log as the server sees it (a read-only mount of
  // the traefik_access_logs volume in production). Unset means the Traefik collector is
  // registered but reports unavailable, so the gap shows on the dashboard.
  TRAEFIK_ACCESS_LOG_PATH: blankAsUnset(z.string()),
  // Optional, no default: the rotated file. SATL-24 rotates with delaycompress, so the newest
  // rotation is plain and older ones are .gz. Unset means <path>.1.
  TRAEFIK_ACCESS_LOG_ROTATED_PATH: blankAsUnset(z.string()),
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
