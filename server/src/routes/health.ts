import type { Hono } from "hono";
import type { CollectorSummary } from "../collector/status.js";
import type { BuildIdentity } from "../lib/build-identity.js";

export type HealthDeps = {
  identity: BuildIdentity;
  /** A bounded database probe (see db.ts): resolves, never hangs. */
  probeDatabase: () => Promise<boolean>;
  /** Counts of collector health. Read only while the database answers. */
  collectors: () => Promise<CollectorSummary>;
};

// `GET /healthz`: liveness and build identity (PRINCIPLES.md section 4).
//
// Unauthenticated on purpose: Docker's HEALTHCHECK and the delivery reconciler
// carry no credentials, and the body holds no secret. Register it ahead of any
// catch-all added later: an SPA fallback answering here with markup reads as "down".
// `collectors` is a SUMMARY of the observed collectors and never moves the status: a
// failing collector means the thing being watched is unwell, not that this service is
// down, and a 503 here would make Docker restart a healthy process. It is null when
// the database is down or the read fails.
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
    let collectors: CollectorSummary | null = null;
    if (up) {
      try {
        collectors = await deps.collectors();
      } catch {
        collectors = null;
      }
    }
    const body = { status: up ? "ok" : "degraded", ...deps.identity, collectors };
    // Two literal status codes keep the response type honest; c.json sets
    // Content-Type: application/json.
    return up ? c.json(body, 200) : c.json(body, 503);
  });
}
