import { isIPv4, isIPv6 } from "node:net";
import { z } from "zod";
import { blankAsDefault, blankAsUnset } from "./lib/env-blank.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Dot-separated labels of letters, digits and inner hyphens: no scheme, port, path, userinfo,
// wildcard, comma or whitespace can match.
const HOSTNAME =
  /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/**
 * A bind address: an IPv4 or IPv6 literal (an IPv6 one may be bracketed, as in a URL) or a hostname.
 * Returned bare, which is what `Bun.serve({ hostname })` takes. A dotted run of digits that is not
 * a valid IPv4 ("999.1.1.1", "10.0.1") is refused rather than treated as a hostname: it is a typo
 * for an address, and resolving it would bind somewhere nobody meant.
 */
function parseBindHost(raw: string): string | null {
  const v = raw.trim();
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1);
    return isIPv6(inner) ? inner : null;
  }
  if (isIPv4(v) || isIPv6(v)) return v;
  if (/^[\d.]+$/.test(v)) return null;
  return HOSTNAME.test(v) ? v.toLowerCase() : null;
}

const httpBaseUrl = () =>
  z
    .url({ protocol: /^https?$/, message: "must be an http(s) URL" })
    .refine((v) => hasNoQueryOrFragment(v), { message: "must have no query or fragment" });

const singleHost = () =>
  z
    .string()
    .trim()
    .regex(HOSTNAME, "must be a single bare hostname (no scheme, port, path, wildcard or list)");

// Every var is one of the three cases in lib/env-blank.ts; a new one that is none
// of them is a bug.
const Env = z
  .object({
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
    // Default, so blank falls through to it (SATL-46). 0.0.0.0 keeps a container reachable and is what
    // Bun binds with no hostname; a local or dev run sets 127.0.0.1. A bad value fails boot: a typo
    // that fell back to all interfaces would widen exposure silently.
    HOST: blankAsDefault(
      z
        .string()
        .default("0.0.0.0")
        .transform((v, ctx) => {
          const host = parseBindHost(v);
          if (host === null) {
            ctx.addIssue({
              code: "custom",
              message:
                "must be an IPv4 or IPv6 address or a bare hostname (no scheme, port or path)",
            });
            return z.NEVER;
          }
          return host;
        }),
    ),
    // Required, deliberately bare: a blank DATABASE_URL must fail boot loudly, there
    // is no default that would not be a guess about where the data is.
    DATABASE_URL: z.url(),
    // Optional, no default. Raw strings here: lib/build-identity.ts decides what is
    // honest enough to report, so the rules live in one tested place.
    VERSION: blankAsUnset(z.string()),
    GIT_SHA: blankAsUnset(z.string()),
    // Required, unprefixed (SATL-16, docs/design.md "Access and credentials"): the Cloudflare
    // Access origin check. A blank one fails boot; there is no default that would not be a guess
    // about which Access application may admit a caller. Neither is a secret.
    CF_ACCESS_TEAM_DOMAIN: z
      .string()
      .trim()
      .regex(HOSTNAME, "must be a bare hostname (no scheme, port or path)")
      .transform((v) => v.toLowerCase()),
    CF_ACCESS_AUD: z.string().trim().regex(/^\S+$/, "must be one non-blank token"),
    // Optional, no default (SATL-19). A JSON array of {name, url|null} replacing the checked-in probe
    // targets; unparseable means the probe collector reports `unavailable`, not a boot failure.
    PROBE_TARGETS: blankAsUnset(z.string()),
    // Optional, no default (SATL-19): the Docker Engine API, a socket path or the http URL of a
    // GET-only proxy. Unset means the Docker collector reports `unavailable`.
    DOCKER_API_BASE: blankAsUnset(z.string()),
    // Optional, no default (SATL-16 ruling 6): the host exporter's state file, an absolute path as the
    // process sees it (a read-only bind mount in production). Not DOCKER_API_BASE, which treats any
    // value starting with '/' as a unix socket. Setting both fails boot (cross-field, below): one source.
    DOCKER_STATE_FILE: blankAsUnset(
      z
        .string()
        .trim()
        .regex(/^\/[^\s\0]+$/, "must be an absolute path with no whitespace"),
    ),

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
    HOST_BACKUP_STATE_PATH: blankAsDefault(
      z.string().default("/var/lib/construct-backup/state.json"),
    ),
    // Optional: a pg_read_all_stats-only role (SATL-23; SATL-16 picks the narrowest role the collector's
    // own check accepts; pg_monitor adds settings and table-scan reads and needs a recorded reason). Unset means the Postgres
    // collector reports unavailable. Never the app's own DATABASE_URL credential.
    PG_MONITOR_URL: blankAsUnset(z.url()),
    // The delivery-ledger reader (SATL-22). Optional, no default: a collector with either unset
    // is still registered and reports `unavailable`. The token is a per-actor Switchyard bearer
    // token, minted separately (SATL-15); it is never logged.
    // The token travels as a bearer header, so cleartext http is accepted only to loopback or to
    // the one host named in SWITCHYARD_ALLOW_HTTP_HOST (checked across fields, below), and a
    // query or fragment is refused because the path is appended to this base.
    SWITCHYARD_URL: blankAsUnset(
      z
        .url({ protocol: /^https?$/, message: "must be an http(s) URL" })
        .refine((v) => hasNoQueryOrFragment(v), {
          message: "must have no query or fragment",
        }),
    ),
    // Optional, no default (SATL-49): one bare hostname (no scheme, port, path, wildcard or list)
    // for which an http SWITCHYARD_URL is accepted, e.g. a container name on the Docker bridge
    // where the token never leaves the host. Unset means http stays loopback-only.
    SWITCHYARD_ALLOW_HTTP_HOST: blankAsUnset(
      z
        .string()
        .trim()
        .regex(
          HOSTNAME,
          "must be a single bare hostname (no scheme, port, path, wildcard or list)",
        ),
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
    // The active-users readers (SATL-32). All optional, no default: a collector with its URL or its
    // token unset is still registered and reports `unavailable`. Each token is a read-only
    // credential for this consumer alone (SATL-31), sent as a bearer header, so cleartext http is
    // accepted only to loopback or to the one host named in the matching *_ALLOW_HTTP_HOST (checked
    // across fields, below), and a query or fragment is refused because the path is appended.
    ARGOSY_URL: blankAsUnset(httpBaseUrl()),
    ARGOSY_ALLOW_HTTP_HOST: blankAsUnset(singleHost()),
    SATLINK_ARGOSY_TOKEN: blankAsUnset(z.string()),
    LYCEUM_URL: blankAsUnset(httpBaseUrl()),
    LYCEUM_ALLOW_HTTP_HOST: blankAsUnset(singleHost()),
    SATLINK_LYCEUM_TOKEN: blankAsUnset(z.string()),
    // The alert posts (SATL-39). All optional, no default: with any of URL, token or handle unset
    // the post task reports `unavailable` and incidents are still recorded. The token is the Catenary bot's
    // bearer, so the cleartext rule is the same as above. The handle names the one person the bot
    // posts to, in their direct conversation.
    CATENARY_URL: blankAsUnset(httpBaseUrl()),
    CATENARY_ALLOW_HTTP_HOST: blankAsUnset(singleHost()),
    SATLINK_CATENARY_BOT_TOKEN: blankAsUnset(z.string()),
    CATENARY_ALERT_HANDLE: blankAsUnset(z.string().trim()),
    // Optional, no default (SATL-221): the origin a BROWSER reaches Catenary at, used only to build the
    // "Posted" chip's link to the thread. Never CATENARY_URL, which is the internal address the bot
    // token goes to. https, or http only for loopback (checked across fields, below); an origin and
    // nothing else, because Catenary's deep link is a hash route. Unset means the chip stays text.
    CATENARY_PUBLIC_URL: blankAsUnset(
      z
        .url({ protocol: /^https?$/, message: "must be an http(s) URL" })
        .refine((v) => hasNoQueryOrFragment(v), { message: "must have no query or fragment" })
        .refine(
          // canParse first: a raw TypeError from `new URL` would carry the input into the boot log.
          (v) => {
            if (!URL.canParse(v)) return false;
            const u = new URL(v);
            return u.pathname === "/" && u.username === "" && u.password === "";
          },
          {
            message: "must be an origin only: no path or userinfo",
          },
        )
        .transform((v) => (URL.canParse(v) ? new URL(v).origin : v)),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.DOCKER_STATE_FILE !== undefined && env.DOCKER_API_BASE !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["DOCKER_STATE_FILE"],
        message: "must not be set together with DOCKER_API_BASE: the collector has one source",
      });
    }
    checkCleartext(ctx, "SWITCHYARD_URL", env.SWITCHYARD_URL, env.SWITCHYARD_ALLOW_HTTP_HOST);
    checkCleartext(ctx, "ARGOSY_URL", env.ARGOSY_URL, env.ARGOSY_ALLOW_HTTP_HOST);
    checkCleartext(ctx, "LYCEUM_URL", env.LYCEUM_URL, env.LYCEUM_ALLOW_HTTP_HOST);
    checkCleartext(ctx, "CATENARY_URL", env.CATENARY_URL, env.CATENARY_ALLOW_HTTP_HOST);
    // A link a browser follows: cleartext only to loopback, never to the internal host the allow-list
    // names, and never at the same host as the bot's own address.
    checkCleartext(ctx, "CATENARY_PUBLIC_URL", env.CATENARY_PUBLIC_URL, undefined, true);
    if (env.CATENARY_PUBLIC_URL !== undefined && env.CATENARY_URL !== undefined) {
      const internal = new URL(env.CATENARY_URL);
      const external = new URL(env.CATENARY_PUBLIC_URL);
      if (
        external.hostname === internal.hostname &&
        external.port === internal.port &&
        !LOOPBACK.has(external.hostname)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["CATENARY_PUBLIC_URL"],
          message: "must not be the address CATENARY_URL points at: that one is internal",
        });
      }
    }
  });

export type Env = z.infer<typeof Env>;

/**
 * Cross-field: a URL's own check cannot see the allowed host. Already-invalid fields are reported
 * by their own issues, so only a well-formed URL gets here. The allowed host stays ONE bare
 * hostname per URL, never a list or a wildcard (CLAUDE.md invariant 8): a bearer token goes there.
 */
function checkCleartext(
  ctx: z.RefinementCtx,
  urlVar: string,
  raw: string | undefined,
  allowedRaw: string | undefined,
  // No allow-list variable exists for this URL: the message must not name one.
  loopbackOnly = false,
): void {
  if (raw === undefined || !URL.canParse(raw)) return;
  const u = new URL(raw);
  if (u.protocol !== "http:") return;
  const host = u.hostname.toLowerCase();
  if (LOOPBACK.has(host)) return;
  const allowVar = urlVar.replace(/_URL$/, "_ALLOW_HTTP_HOST");
  const allowed = allowedRaw?.toLowerCase();
  if (loopbackOnly) {
    ctx.addIssue({
      code: "custom",
      path: [urlVar],
      message: "http is allowed only for localhost, 127.0.0.1 or ::1; use https",
    });
    return;
  }
  if (allowed !== undefined && host === allowed) return;
  ctx.addIssue({
    code: "custom",
    path: [urlVar],
    message:
      allowed === undefined
        ? `http is allowed only for localhost, 127.0.0.1 or ::1 (or the host named in ${allowVar}); use https`
        : `http host does not equal ${allowVar} and is not loopback; use https`,
  });
}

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

function hasNoQueryOrFragment(raw: string): boolean {
  // An unparseable string must fail validation, not throw: the raw TypeError carries the whole
  // input, userinfo included, into the boot log.
  if (!URL.canParse(raw)) return false;
  const u = new URL(raw);
  return u.search === "" && u.hash === "" && !raw.includes("?") && !raw.includes("#");
}
