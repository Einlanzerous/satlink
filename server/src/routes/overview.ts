import { OVERVIEW_ENVS, type OverviewEnv } from "@satlink/shared";
import type { Hono } from "hono";
import type { OverviewSource } from "../overview/index.js";

// `GET /api/overview?env=prod|dev|both` (default prod), docs/api.md. Auth is applied to all of
// /api in app.ts, not here, so a new route cannot forget it.
export function mountOverview(app: Hono, overview: OverviewSource): void {
  app.get("/api/overview", async (c) => {
    const raw = c.req.query("env") ?? "prod";
    const env = OVERVIEW_ENVS.find((e) => e === raw);
    if (!env) return c.json({ error: "env must be prod, dev or both" }, 400);
    try {
      return c.json(await overview(env satisfies OverviewEnv), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "overview unavailable" }, 503);
    }
  });
}
