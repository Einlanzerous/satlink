import postgres from "postgres";
import { TIMED_OUT, withTimeout } from "../../../lib/with-timeout.js";
import type { CollectResult, Collector } from "../../types.js";

export const POSTGRES_COLLECTOR = "postgres";
export const METRIC_CONNECTIONS = "pg_connections";
export const METRIC_NON_IDLE = "pg_connections_non_idle";
export const METRIC_MAX = "pg_max_connections";
/** Server-level subject. A bare `pg` cannot collide with `pg:<dbname>`. */
export const SERVER_SUBJECT = "pg";

/** One row per database that accepts connections, zero-connection ones included. */
export interface ActivityRow {
  datname: string;
  connections: number;
  nonIdle: number;
  /** Same on every row; it travels with the counts so the check and the data are one snapshot. */
  isMonitor: boolean;
  maxConnections: number;
}

// Aggregates only: the sampler never selects a query text, user, client address or
// application name, so a leak is impossible rather than merely unlikely (a test pins it).
// The LEFT JOIN from pg_database is what makes a database nobody is connected to a real
// 0 instead of a missing row; it is only trusted because the query itself succeeded.
// backend_type filters out autovacuum and other server processes, which are not
// connections anyone opened. The sampler's own connection is counted, as it is real load.
export const ACTIVITY_SQL = `
SELECT d.datname AS datname,
       count(a.pid)::int AS connections,
       (count(a.pid) FILTER (WHERE a.state IS DISTINCT FROM 'idle'))::int AS non_idle,
       pg_has_role(current_user, 'pg_monitor', 'member') AS is_monitor,
       current_setting('max_connections')::int AS max_connections
FROM pg_database d
LEFT JOIN pg_stat_activity a ON a.datid = d.oid AND a.backend_type = 'client backend'
WHERE d.datallowconn
GROUP BY d.datname
ORDER BY d.datname`;

export const NOT_MONITOR_REASON = "role lacks pg_monitor; counts would be incomplete";

/**
 * Without pg_monitor membership Postgres hides the state of other users' sessions, so a
 * count read through such a role is too low and would draw as a real dip. Refuse it.
 */
export function toResult(rows: readonly ActivityRow[], ts: Date): CollectResult {
  const first = rows[0];
  if (!first) return { unavailable: "pg_database returned no rows" };
  if (!rows.every((r) => r.isMonitor)) return { unavailable: NOT_MONITOR_REASON };
  return {
    samples: [
      { subject: SERVER_SUBJECT, metric: METRIC_MAX, ts, value: first.maxConnections },
      ...rows.flatMap((r) => [
        { subject: `pg:${r.datname}`, metric: METRIC_CONNECTIONS, ts, value: r.connections },
        { subject: `pg:${r.datname}`, metric: METRIC_NON_IDLE, ts, value: r.nonIdle },
      ]),
    ],
  };
}

/**
 * One short-lived connection per run: `max: 1`, closed in `finally`, so the sampler holds a
 * single slot for milliseconds a minute and never leaks across runs. Both deadlines matter:
 * postgres-js queues a query against an unreachable server instead of rejecting it
 * (CLAUDE.md invariant 7). Failures are rethrown WITHOUT the driver's message, which can
 * echo connection details; an error run is a gap, never a 0.
 */
export async function readActivity(url: string, deadlineMs: number): Promise<ActivityRow[]> {
  const sql = postgres(url, {
    max: 1,
    idle_timeout: 5,
    connect_timeout: Math.max(1, Math.ceil(deadlineMs / 2000)),
    prepare: false,
    connection: { statement_timeout: deadlineMs },
  });
  try {
    const rows = await withTimeout(
      sql.unsafe<
        {
          datname: string;
          connections: number;
          non_idle: number;
          is_monitor: boolean;
          max_connections: number;
        }[]
      >(ACTIVITY_SQL),
      deadlineMs,
    );
    if (rows === TIMED_OUT) throw new Error(`postgres sampler timed out after ${deadlineMs}ms`);
    return rows.map((r) => ({
      datname: r.datname,
      connections: r.connections,
      nonIdle: r.non_idle,
      isMonitor: r.is_monitor,
      maxConnections: r.max_connections,
    }));
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("postgres sampler")) throw err;
    const code = (err as { code?: unknown } | null)?.code;
    throw new Error(
      `postgres sampler query failed (${typeof code === "string" ? code : "no code"})`,
      { cause: err },
    );
  } finally {
    // Bounded: a dead server must not hold the run open at shutdown either.
    await sql.end({ timeout: 1 }).catch(() => {});
  }
}

export interface PostgresCollectorOpts {
  /** PG_MONITOR_URL; the owner creates the pg_monitor-only role in SATL-15. */
  url: string | undefined;
  /** Injectable so unit tests need no server. */
  read?: typeof readActivity;
  now?: () => Date;
}

export const SAMPLER_DEADLINE_MS = 5_000;

export function createPostgresCollector(opts: PostgresCollectorOpts): Collector {
  const read = opts.read ?? readActivity;
  const now = opts.now ?? (() => new Date());
  return {
    name: POSTGRES_COLLECTOR,
    intervalMs: 60_000,
    // Above the sampler's own deadline, so its precise error wins over the generic one.
    timeoutMs: SAMPLER_DEADLINE_MS + 2_000,
    async collect(): Promise<CollectResult> {
      if (!opts.url) return { unavailable: "PG_MONITOR_URL is not set (role created in SATL-15)" };
      return toResult(await read(opts.url, SAMPLER_DEADLINE_MS), now());
    },
  };
}
