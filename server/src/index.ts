import { SERVICE_NAME } from "@satlink/shared";
import { createApp } from "./app.js";
import { createDatabase } from "./db.js";
import { parseEnv } from "./env.js";
import { resolveBuildIdentity } from "./lib/build-identity.js";
import { startDbWatchdog } from "./lib/db-watchdog.js";
import { runMigrations } from "./lib/migrate.js";

// Fixed rather than env knobs: none is a tuning decision yet. The ping deadline is
// under Docker's 5s HEALTHCHECK timeout so /healthz always answers in time.
const PING_TIMEOUT_MS = 2_000;
const WATCHDOG_INTERVAL_MS = 10_000;
const WATCHDOG_FAILURE_THRESHOLD = 6;

async function main(): Promise<void> {
  // Nothing parses the environment at import, so a bad one fails here, loudly.
  const env = parseEnv(process.env);
  const log = (m: string) => console.log(`[${SERVICE_NAME}] ${m}`);

  await runMigrations(env.DATABASE_URL);
  log("migrations applied");

  const database = createDatabase(env.DATABASE_URL, { pingTimeoutMs: PING_TIMEOUT_MS });
  const identity = resolveBuildIdentity(env);
  const app = createApp({ identity, probeDatabase: database.ping });

  const stopWatchdog = startDbWatchdog({
    ping: database.ping,
    intervalMs: WATCHDOG_INTERVAL_MS,
    threshold: WATCHDOG_FAILURE_THRESHOLD,
    onSustainedFailure: ({ failures, elapsedMs }) => {
      console.error(
        `[db-watchdog] database unreachable for ${elapsedMs}ms (${failures} failed pings): ` +
          "exiting so the container restarts and resolves the database address again",
      );
      process.exit(1);
    },
  });

  const server = Bun.serve({ port: env.PORT, fetch: app.fetch });
  log(`listening on :${server.port}, version ${identity.version}`);

  const shutdown = async () => {
    // Stop the watchdog first: closing the pool makes the next ping fail, and an
    // orderly stop must not read as an outage.
    stopWatchdog();
    await server.stop();
    await database.shutdown();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main().catch((err: unknown) => {
  console.error(`[${SERVICE_NAME}] failed to start:`, err);
  process.exit(1);
});
