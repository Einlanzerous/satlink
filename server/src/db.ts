import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { TIMED_OUT, withTimeout } from "./lib/with-timeout.js";

export type Database = ReturnType<typeof createDatabase>;

/**
 * The process's database access. A factory, not module-scope clients: importing
 * this module opens nothing, so tests and tools can load it freely.
 *
 * `pingTimeoutMs` is the deadline on every liveness probe. It is a parameter only
 * so tests can shorten it.
 */
export function createDatabase(url: string, opts: { pingTimeoutMs: number }) {
  // `prepare: false` keeps the pool compatible with a transaction-mode pooler in front
  // of Postgres, and prepared statements buy nothing at this query volume.
  const pool = postgres(url, { max: 10, idle_timeout: 30, connect_timeout: 5, prepare: false });
  // A connection reserved for liveness. postgres-js queues a query when every pool
  // connection is checked out, so a `SELECT 1` on the shared pool cannot tell "the
  // server is not there" from "all ten slots were busy". The watchdog answers a
  // timeout by exiting, which fixes the first and worsens the second. Lazy like
  // every postgres-js client: a process that never pings never opens it. Against a
  // dead server a probe queues here and times out each time, until the watchdog
  // exits the process (about 60s).
  const liveness = postgres(url, { max: 1, idle_timeout: 30, connect_timeout: 5, prepare: false });

  return {
    db: drizzle(pool),
    /** One bounded round trip. False covers both a rejection and a missed deadline. */
    async ping(): Promise<boolean> {
      try {
        return (await withTimeout(liveness`SELECT 1`, opts.pingTimeoutMs)) !== TIMED_OUT;
      } catch {
        return false;
      }
    },
    async shutdown(): Promise<void> {
      await Promise.all([pool.end({ timeout: 5 }), liveness.end({ timeout: 5 })]);
    },
  };
}
