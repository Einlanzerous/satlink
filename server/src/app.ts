import { Hono } from "hono";
import { mountHealth, type HealthDeps } from "./routes/health.js";

export type AppDeps = HealthDeps;

/**
 * The HTTP app, built from injected dependencies so tests drive it through
 * `app.request()` with a fake probe and no database. One process serves the API
 * and, later, the scheduled collectors (docs/design.md).
 */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  mountHealth(app, deps);
  return app;
}
