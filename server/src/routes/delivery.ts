import type { Hono } from "hono";
import type { DeliverySource } from "../delivery/index.js";

// `GET /api/delivery`, docs/api.md. Auth is applied to all of /api in app.ts, not here, so a new
// route cannot forget it.
export function mountDelivery(app: Hono, delivery: DeliverySource): void {
  app.get("/api/delivery", async (c) => {
    try {
      return c.json(await delivery(), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "delivery unavailable" }, 503);
    }
  });
}
