import type { Hono } from "hono";
import type { AlertsSource } from "../alerts/read.js";

// `GET /api/alerts`, docs/api.md. Auth is applied to all of /api in app.ts, not here, so a new
// route cannot forget it. The only route is a GET: acknowledging or testing a post is not offered.
export function mountAlerts(app: Hono, alerts: AlertsSource): void {
  app.get("/api/alerts", async (c) => {
    try {
      return c.json(await alerts(), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "alerts unavailable" }, 503);
    }
  });
}
