import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import { TIMED_OUT, withTimeout } from "./with-timeout.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle/migrations", import.meta.url));

// Ceiling on a whole migration run. Not an env knob: it exists for the one case
// connect_timeout does not cover, a host that neither accepts nor refuses (a
// blackhole route), where postgres-js retries with backoff and boot would hang for
// ever in a container docker leaves "starting".
const MIGRATE_TIMEOUT_MS = 60_000;

/**
 * Apply pending migrations on a dedicated single connection, then close it.
 * Idempotent: drizzle records applied migrations, so a second run is a no-op.
 * Migrations follow the five rules in switchyard's docs/migrations.md (see
 * docs/design.md here): additive, batched backfills, no destructive change in one
 * step, no subquery CHECKs, indexes CONCURRENTLY on populated tables.
 */
export async function runMigrations(url: string, timeoutMs = MIGRATE_TIMEOUT_MS): Promise<void> {
  // IF NOT EXISTS notices on every run after the first are noise, not news.
  const client = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} });
  try {
    const result = await withTimeout(migrate(drizzle(client), { migrationsFolder }), timeoutMs);
    if (result === TIMED_OUT) throw new Error(`migrations did not finish within ${timeoutMs}ms`);
  } finally {
    // Bounded: ending a client with a stuck queued query would otherwise wait on it.
    await client.end({ timeout: 1 });
  }
}
