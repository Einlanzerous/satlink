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
  /** Same on every row: the role inherits pg_read_all_stats, the privilege that unhides other sessions. */
  canSeeAll: boolean;
  /** Same on every row: client backends whose state is hidden from this role. */
  hiddenRows: number;
  maxConnections: number;
}

// Aggregates only: the sampler never selects a query text, user, client address or
// application name, so a leak is impossible rather than merely unlikely (a test pins it).
// The LEFT JOIN from pg_database is what makes a database nobody is connected to a real
// 0 instead of a missing row; it is only trusted because the query itself succeeded.
// hidden_rows: a session this role may not inspect comes back with backend_type NULL but its
// datid still set (measured on postgres:16: a plain role sees another user's session as
// datid 5, state NULL, backend_type NULL), so the join above silently skips it. Server
// processes also have a NULL backend_type there but no datid, hence the datid test.
// backend_type filters out autovacuum and other server processes, which are not
// connections anyone opened. The sampler's own connection is counted, as it is real load.
export const ACTIVITY_SQL = `
SELECT d.datname AS datname,
       count(a.pid)::int AS connections,
       (count(a.pid) FILTER (WHERE a.state IS DISTINCT FROM 'idle'))::int AS non_idle,
       pg_has_role(current_user, 'pg_read_all_stats', 'usage') AS can_see_all,
       (SELECT count(*) FROM pg_stat_activity h
         WHERE h.backend_type IS NULL AND h.datid IS NOT NULL)::int AS hidden_rows,
       current_setting('max_connections')::int AS max_connections
FROM pg_database d
LEFT JOIN pg_stat_activity a ON a.datid = d.oid AND a.backend_type = 'client backend'
WHERE d.datallowconn
GROUP BY d.datname
ORDER BY d.datname`;

export const NOT_MONITOR_REASON = "role lacks pg_read_all_stats; counts would be incomplete";
export const HIDDEN_ROWS_REASON = "pg_stat_activity shows hidden rows; counts would be incomplete";

/**
 * Postgres hides other users' sessions from a role that does not hold pg_read_all_stats, and
 * a count read through such a role is too low: it would be stored as a real 0 or dip.
 * pg_monitor membership is not the test, because visibility follows INHERITED privileges: a
 * NOINHERIT member passes a membership check and still sees nothing. So the guard tests the
 * privilege actually needed (USAGE, which respects inheritance), and a second guard refuses
 * any run whose own query saw hidden rows, whatever the role check said.
 */
export function toResult(rows: readonly ActivityRow[], ts: Date): CollectResult {
  const first = rows[0];
  if (!first) return { unavailable: "pg_database returned no rows" };
  if (!rows.every((r) => r.canSeeAll)) return { unavailable: NOT_MONITOR_REASON };
  if (rows.some((r) => r.hiddenRows > 0)) return { unavailable: HIDDEN_ROWS_REASON };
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
  let sql: postgres.Sql;
  try {
    sql = postgres(url, {
      max: 1,
      idle_timeout: 5,
      connect_timeout: Math.max(1, Math.ceil(deadlineMs / 2000)),
      prepare: false,
      connection: { statement_timeout: deadlineMs },
    });
  } catch {
    // No cause and no message: both can quote the URL, password included.
    throw new Error("postgres sampler: PG_MONITOR_URL is not a usable connection URL");
  }
  try {
    const rows = await withTimeout(
      sql.unsafe<
        {
          datname: string;
          connections: number;
          non_idle: number;
          can_see_all: boolean;
          hidden_rows: number;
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
      canSeeAll: r.can_see_all,
      hiddenRows: r.hidden_rows,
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
  /** PG_MONITOR_URL; the owner creates the pg_read_all_stats-only role (SATL-16). */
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
