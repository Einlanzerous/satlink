import { Hono } from "hono";
import type { CollectorStatusSource } from "./collector/status.js";
import { bearerAuth } from "./routes/auth.js";
import { mountCollectors } from "./routes/collectors.js";
import type { OverviewSource } from "./overview/index.js";
import { mountOverview } from "./routes/overview.js";
import type { ServiceSource } from "./services/index.js";
import { mountServices } from "./routes/services.js";
import type { PracticesSource } from "./practices/index.js";
import { mountPractices } from "./routes/practices.js";
import { mountStatic } from "./routes/static.js";
import { mountHealth, type HealthDeps } from "./routes/health.js";

export type AppDeps = Omit<HealthDeps, "collectors"> & {
  collectors: CollectorStatusSource;
  overview: OverviewSource;
  services: ServiceSource;
  practices: PracticesSource;
  /** Blank is already unset here. Unset refuses every /api request. */
  apiToken: string | undefined;
  /** The built client. Unset serves the API only (a dev run with no client build). */
  staticRoot?: string;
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
  mountServices(app, deps.services);
  mountPractices(app, deps.practices);
  // A mistyped API path is a JSON 404, never the SPA fallback below.
  app.all("/api", (c) => c.json({ error: "not found" }, 404));
  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));
  if (deps.staticRoot !== undefined) mountStatic(app, { root: deps.staticRoot });
  return app;
}
