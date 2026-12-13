import type { Hono } from "hono";
import type { EvalsSource } from "../evals/index.js";

// `GET /api/evals`, docs/api.md. Auth is applied to all of /api in app.ts, not here, so a new
// route cannot forget it.
export function mountEvals(app: Hono, evals: EvalsSource): void {
  app.get("/api/evals", async (c) => {
    try {
      return c.json(await evals(), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "evals unavailable" }, 503);
    }
  });
}
