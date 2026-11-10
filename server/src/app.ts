import { Hono } from "hono";
import type { CollectorStatusSource } from "./collector/status.js";
import { bearerAuth } from "./routes/auth.js";
import { mountCollectors } from "./routes/collectors.js";
import type { OverviewSource } from "./overview/index.js";
import { mountOverview } from "./routes/overview.js";
import type { PracticesSource } from "./practices/index.js";
import { mountPractices } from "./routes/practices.js";
import { mountHealth, type HealthDeps } from "./routes/health.js";

export type AppDeps = Omit<HealthDeps, "collectors"> & {
  collectors: CollectorStatusSource;
  overview: OverviewSource;
  /** Optional so a test of another route need not build one; main() always passes it. */
  practices?: PracticesSource;
  /** Blank is already unset here. Unset refuses every /api request. */
  apiToken: string | undefined;
};

/**
 * The HTTP app, built from injected dependencies so tests drive it through
 * `app.request()` with a fake probe and no database. One process serves the API
 * and the scheduled collectors (docs/design.md).
 */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  mountHealth(app, { ...deps, collectors: deps.collectors.summary });
  // One gate for the whole surface, registered before any /api route.
  app.use("/api/*", bearerAuth(deps.apiToken));
  mountCollectors(app, deps.collectors);
  mountOverview(app, deps.overview);
  if (deps.practices) mountPractices(app, deps.practices);
  return app;
}
