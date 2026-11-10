import type { Hono } from "hono";
import type { CollectorStatusSource } from "../collector/status.js";

// `GET /api/collectors`: each registered collector's latest run and whether it is
// stale. Auth is applied to all of /api in app.ts, not here, so a new route cannot
// forget it.
export function mountCollectors(app: Hono, source: CollectorStatusSource): void {
  app.get("/api/collectors", async (c) => {
    try {
      return c.json({ collectors: await source.list() }, 200);
    } catch {
      return c.json({ error: "run status unavailable" }, 503);
    }
  });
}
