import { DEFAULT_SERVICE_RANGE, OVERVIEW_ENVS, SERVICE_RANGES } from "@satlink/shared";
import type { Hono } from "hono";
import type { ServiceSource } from "../services/index.js";

// `GET /api/services/{name}?env=prod|dev|both&range=1h|3h|24h|3d` (defaults prod and 24h), docs/api.md. Auth is applied to all
// of /api in app.ts, not here, so a new route cannot forget it.
export function mountServices(app: Hono, services: ServiceSource): void {
  app.get("/api/services/:name", async (c) => {
    // One `env`, spelled exactly: a repeated or bracketed one (`env[]`) is ambiguous, not a default.
    const params = new URL(c.req.url).searchParams;
    const given = params.getAll("env");
    const bracketed = [...params.keys()].some((k) => k.startsWith("env["));
    if (given.length > 1 || bracketed) return c.json({ error: "env must be given once" }, 400);
    const raw = given[0] ?? "prod";
    const env = OVERVIEW_ENVS.find((e) => e === raw);
    if (!env) return c.json({ error: "env must be prod, dev or both" }, 400);
    // The chart's range, spelled exactly once. `from` and `to` belong to the custom range (a later
    // row) and are refused here; every 400 body is fixed and echoes nothing the client sent.
    const ranges = params.getAll("range");
    if (ranges.length > 1 || [...params.keys()].some((k) => k.startsWith("range["))) {
      return c.json({ error: "range must be given once" }, 400);
    }
    const range = SERVICE_RANGES.find((r) => r === (ranges[0] ?? DEFAULT_SERVICE_RANGE));
    if (!range) return c.json({ error: "range must be 1h, 3h, 24h or 3d" }, 400);
    if ([...params.keys()].some((k) => k === "from" || k === "to" || /^(from|to)\[/.test(k))) {
      return c.json({ error: "from and to are not accepted" }, 400);
    }
    // The name is looked up in the registered list and never echoed, so a hostile one costs a Set
    // lookup: it reaches neither the cache nor the store.
    const name = c.req.param("name");
    if (!services.known(name)) return c.json({ error: "not found" }, 404);
    try {
      return c.json(await services.get(name, env, range), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "service unavailable" }, 503);
    }
  });
  // A path under /api/services/ that names no service (`/api/services/`, a trailing slash, a second
  // segment) gets the same fixed body as an unknown name, not the framework's plain-text 404.
  app.all("/api/services/*", (c) => c.json({ error: "not found" }, 404));
}
