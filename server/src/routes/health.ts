import type { Hono } from "hono";
import type { BuildIdentity } from "../lib/build-identity.js";

export type HealthDeps = {
  identity: BuildIdentity;
  /** A bounded database probe (see db.ts): resolves, never hangs. */
  probeDatabase: () => Promise<boolean>;
};

// `GET /healthz`: liveness and build identity (PRINCIPLES.md section 4).
//
// Unauthenticated on purpose: Docker's HEALTHCHECK and the delivery reconciler
// carry no credentials, and the body holds no secret. Register it ahead of any
// catch-all added later: an SPA fallback answering here with markup reads as "down".
// `version` and `sha` are in the body on the 503 path too, in the same shape: a
// degraded service is still running a version, and it is the one worth identifying.
export function mountHealth(app: Hono, deps: HealthDeps): void {
  app.get("/healthz", async (c) => {
    let up: boolean;
    try {
      up = await deps.probeDatabase();
    } catch {
      up = false;
    }
    const body = { status: up ? "ok" : "degraded", ...deps.identity };
    // Two literal status codes keep the response type honest; c.json sets
    // Content-Type: application/json.
    return up ? c.json(body, 200) : c.json(body, 503);
  });
}
