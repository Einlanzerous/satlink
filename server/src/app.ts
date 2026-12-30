import { Hono, type MiddlewareHandler } from "hono";
import type { CollectorStatusSource } from "./collector/status.js";
import { mountCollectors } from "./routes/collectors.js";
import type { OverviewSource } from "./overview/index.js";
import { mountOverview } from "./routes/overview.js";
import type { ServiceSource } from "./services/index.js";
import { mountServices } from "./routes/services.js";
import type { PracticesSource } from "./practices/index.js";
import { mountPractices } from "./routes/practices.js";
import type { EvalsSource } from "./evals/index.js";
import { mountEvals } from "./routes/evals.js";
import type { BoxSource } from "./box/index.js";
import { mountBox } from "./routes/box.js";
import type { DeliverySource } from "./delivery/index.js";
import { mountDelivery } from "./routes/delivery.js";
import type { AlertsSource } from "./alerts/read.js";
import { mountAlerts } from "./routes/alerts.js";
import { mountVersion } from "./routes/version.js";
import { mountStatic } from "./routes/static.js";
import { mountHealth, type HealthDeps } from "./routes/health.js";

export type AppDeps = Omit<HealthDeps, "collectors"> & {
  collectors: CollectorStatusSource;
  overview: OverviewSource;
  services: ServiceSource;
  practices: PracticesSource;
  evals: EvalsSource;
  box: BoxSource;
  delivery: DeliverySource;
  alerts: AlertsSource;
  /** The Access origin check (lib/access.ts): every request except `GET /healthz` passes it. */
  access: MiddlewareHandler;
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
  // One gate for the whole surface (the client too), registered before any route. It lets
  // `GET /healthz` through and nothing else, so a route added later inherits it.
  app.use("*", deps.access);
  mountHealth(app, { ...deps, collectors: deps.collectors.summary });
  mountVersion(app, deps.identity);
  mountCollectors(app, deps.collectors);
  mountOverview(app, deps.overview);
  mountServices(app, deps.services);
  mountPractices(app, deps.practices);
  mountBox(app, deps.box);
  mountEvals(app, deps.evals);
  mountDelivery(app, deps.delivery);
  mountAlerts(app, deps.alerts);
  // A mistyped API path is a JSON 404, never the SPA fallback below.
  app.all("/api", (c) => c.json({ error: "not found" }, 404));
  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));
  if (deps.staticRoot !== undefined) mountStatic(app, { root: deps.staticRoot });
  return app;
}
