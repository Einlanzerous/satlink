import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { SERVICE_NAME } from "@satlink/shared";
import { dbAlertStore } from "./alerts/store.js";
import { createAlerts } from "./alerts/read.js";
import { createEvaluateTask, createPostTask } from "./alerts/task.js";
import { createApp } from "./app.js";
import { collectorTask } from "./collector/run.js";
import { dbMaintenanceStore, maintenanceTasks, TouchedHours } from "./collector/maintenance.js";
import { buildCollectors } from "./collector/registry.js";
import { createScheduler } from "./collector/scheduler.js";
import { createCollectorStatus } from "./collector/status.js";
import { createOverview, probeTargetNames } from "./overview/index.js";
import { createServices } from "./services/index.js";
import { practicesTasks } from "./collector/collectors/practices/index.js";
import { createPractices } from "./practices/index.js";
import { createEvals } from "./evals/index.js";
import { createBox } from "./box/index.js";
import { createDelivery } from "./delivery/index.js";
import { createDatabase } from "./db.js";
import { parseEnv } from "./env.js";
import { createAccessGate } from "./lib/access.js";
import { resolveBuildIdentity } from "./lib/build-identity.js";
import { startDbWatchdog } from "./lib/db-watchdog.js";
import { runMigrations } from "./lib/migrate.js";
import { latestRuns, recordRun } from "./store/runs.js";
import { clock } from "./store/types.js";
import { insertSamples } from "./store/samples.js";

// Fixed rather than env knobs: none is a tuning decision yet. The ping deadline is
// under Docker's 5s HEALTHCHECK timeout so /healthz always answers in time.
const PING_TIMEOUT_MS = 2_000;
const WATCHDOG_INTERVAL_MS = 10_000;
const WATCHDOG_FAILURE_THRESHOLD = 6;
// How long shutdown waits for in-flight runs; under Docker's default 10s stop grace.
const SCHEDULER_STOP_DEADLINE_MS = 5_000;
// Access refusals are counted per request and logged as one line a minute (lib/access.ts).
const REFUSAL_LOG_INTERVAL_MS = 60_000;
// The built client sits beside server/ in the image (Dockerfile) and in a checkout.
const CLIENT_DIST = fileURLToPath(new URL("../../client/dist", import.meta.url));

async function main(): Promise<void> {
  // Nothing parses the environment at import, so a bad one fails here, loudly.
  const env = parseEnv(process.env);
  const log = (m: string) => console.log(`[${SERVICE_NAME}] ${m}`);

  await runMigrations(env.DATABASE_URL);
  log("migrations applied");

  const database = createDatabase(env.DATABASE_URL, { pingTimeoutMs: PING_TIMEOUT_MS });
  const identity = resolveBuildIdentity(env);
  const { db } = database;

  const alertStore = dbAlertStore(db);
  const collectors = buildCollectors({ env, db });
  const touched = new TouchedHours();
  const tasks = [
    ...collectors.map((c) =>
      collectorTask(c, {
        insertSamples: (batch) => insertSamples(db, batch),
        onTouched: (hours) => touched.add(hours),
      }),
    ),
    ...maintenanceTasks({
      store: dbMaintenanceStore(db),
      touched,
      collectorLagMs: Math.max(0, ...collectors.map((c) => c.intervalMs + c.timeoutMs)),
    }),
    ...practicesTasks({ env, db }),
    createEvaluateTask({ store: alertStore }),
    createPostTask({ env, store: alertStore }),
  ];
  const scheduler = createScheduler({
    tasks,
    record: async (run) => {
      await recordRun(db, run);
      // Name and status only, never the reason: a collector that fails every tick must be
      // visible in `docker logs`, and a reason can carry whatever its source said.
      if (run.status === "error") console.warn(`[scheduler] ${run.collector}: run ended in error`);
    },
    log: (m) => console.warn(`[scheduler] ${m}`),
  });
  const status = createCollectorStatus({
    scheduler,
    latestRuns: () => latestRuns(db),
    now: clock.now,
    startedAt: new Date(),
  });
  if (!existsSync(join(CLIENT_DIST, "index.html"))) {
    log("client build not found: serving the API only (run `bun run build`)");
  }
  const access = createAccessGate({
    teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
    aud: env.CF_ACCESS_AUD,
  });
  const alerts = createAlerts({ store: alertStore, collectors: status, env });
  const practices = createPractices({ db, collectors: status });
  const evals = createEvals({ db, collectors: status });
  const app = createApp({
    identity,
    probeDatabase: database.ping,
    collectors: status,
    overview: createOverview({
      db,
      collectors: status,
      targets: probeTargetNames(env),
      mounts: env.HOST_DISK_MOUNTS,
      practices,
      evals,
      alerts,
    }),
    services: createServices({ db, collectors: status, targets: probeTargetNames(env) }),
    practices,
    evals,
    box: createBox({ db, collectors: status, mounts: env.HOST_DISK_MOUNTS }),
    delivery: createDelivery({ db, collectors: status }),
    alerts,
    access: access.middleware,
    staticRoot: CLIENT_DIST,
  });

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

  const refusalLog = setInterval(access.flushRefusals, REFUSAL_LOG_INTERVAL_MS);
  scheduler.start();
  const server = Bun.serve({ hostname: env.HOST, port: env.PORT, fetch: app.fetch });
  log(
    `listening on ${env.HOST.includes(":") ? `[${env.HOST}]` : env.HOST}:${server.port}, version ${identity.version}`,
  );

  const shutdown = async () => {
    // Stop the watchdog first: closing the pool makes the next ping fail, and an
    // orderly stop must not read as an outage.
    stopWatchdog();
    clearInterval(refusalLog);
    // Before the pool closes: a run still writing would fail on a closed pool.
    const { abandoned } = await scheduler.stop(SCHEDULER_STOP_DEADLINE_MS);
    if (abandoned.length > 0) log(`abandoned in-flight runs: ${abandoned.join(", ")}`);
    await server.stop();
    await database.shutdown();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

// Collector code is third-party to the runtime: the scheduler handles every promise it
// owns, and this catches a stray one a collector leaves behind, so a bad collector
// cannot take the dashboard down. It swallows rejections process-wide, including ones that
// are not a collector's: that is acceptable because the failures that matter still end the
// process by other routes (the DB watchdog exits on sustained database failure, boot errors
// exit in main().catch), and the rejection is logged, not hidden.
process.on("unhandledRejection", (reason) => {
  console.error(`[${SERVICE_NAME}] unhandled rejection (not fatal):`, reason);
});

main().catch((err: unknown) => {
  console.error(`[${SERVICE_NAME}] failed to start:`, err);
  process.exit(1);
});
