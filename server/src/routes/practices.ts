import type { Hono } from "hono";
import type { PracticesSource } from "../practices/index.js";

// `GET /api/practices`, docs/api.md. Auth is applied to all of /api in app.ts, not here, so a new
// route cannot forget it. Filters (has a gap, services only) are the client's.
export function mountPractices(app: Hono, practices: PracticesSource): void {
  app.get("/api/practices", async (c) => {
    try {
      return c.json(await practices(), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "practices unavailable" }, 503);
    }
  });
}
