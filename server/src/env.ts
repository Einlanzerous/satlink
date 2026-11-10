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

  // Host collectors (SATL-20). Paths are as the process sees them: inside the container a
  // mount that is not bound in would statfs the container filesystem, so these must name
  // bound paths (docs/collectors/host.md).
  HOST_DISK_MOUNTS: blankAsDefault(
    z
      .string()
      .default("/mnt/ssd_storage,/data,/")
      .transform((v) => v.split(",").map((m) => m.trim()))
      .pipe(
        z
          .array(z.string().regex(/^\/\S*$/, "must be an absolute path"))
          .refine((a) => new Set(a).size === a.length, "must not repeat a mount"),
      ),
  ),
  HOST_ROCM_SMI_BIN: blankAsDefault(z.string().default("rocm-smi")),
  // Optional, no default: unset leaves rocm-smi as the only GPU source.
  HOST_APERTURE_URL: blankAsUnset(z.httpUrl()),
  HOST_BACKUP_STATE_PATH: blankAsDefault(
    z.string().default("/var/lib/construct-backup/state.json"),
  ),
  // Optional: a pg_monitor-only role (SATL-23, created in SATL-15). Unset means the Postgres
  // collector reports unavailable. Never the app's own DATABASE_URL credential.
  PG_MONITOR_URL: blankAsUnset(z.url()),
  // The delivery-ledger reader (SATL-22). Optional, no default: a collector with either unset
  // is still registered and reports `unavailable`. The token is a per-actor Switchyard bearer
  // token, minted separately (SATL-15); it is never logged.
  // The token travels as a bearer header, so cleartext http is accepted only to loopback, and a
  // query or fragment is refused because the path is appended to this base.
  SWITCHYARD_URL: blankAsUnset(
    z
      .url({ protocol: /^https?$/, message: "must be an http(s) URL" })
      .refine((v) => safeSwitchyardBase(v), {
        message:
          "must be https (http only for localhost, 127.0.0.1 or ::1) with no query or fragment",
      }),
  ),
  SWITCHYARD_TOKEN: blankAsUnset(z.string()),
  // Optional, no default: the Traefik access log as the server sees it (a read-only mount of
  // the traefik_access_logs volume in production). Unset means the Traefik collector is
  // registered but reports unavailable, so the gap shows on the dashboard.
  TRAEFIK_ACCESS_LOG_PATH: blankAsUnset(z.string()),
  // Optional, no default: the rotated file. SATL-24 rotates with delaycompress, so the newest
  // rotation is plain and older ones are .gz. Unset means <path>.1.
  TRAEFIK_ACCESS_LOG_ROTATED_PATH: blankAsUnset(z.string()),
  // Optional, no default (SATL-35): the practices scan's GitHub token, a fine-grained read-only
  // token for this consumer alone (recorded in Signet under SATL-15/16). Unset means the scan task
  // reports `unavailable` and writes nothing. Never logged, never echoed.
  PRACTICES_GITHUB_TOKEN: blankAsUnset(z.string()),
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

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function safeSwitchyardBase(raw: string): boolean {
  const u = new URL(raw);
  if (u.search !== "" || u.hash !== "" || raw.includes("?") || raw.includes("#")) return false;
  return u.protocol === "https:" || LOOPBACK.has(u.hostname);
}
