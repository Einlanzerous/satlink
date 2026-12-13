import { BOX_RANGES } from "@satlink/shared";
import type { Hono } from "hono";
import type { BoxSource } from "../box/index.js";

// `GET /api/box?range=24h|7d|30d` (default 7d), docs/api.md. Auth is applied to all of /api in
// app.ts, not here, so a new route cannot forget it.
export function mountBox(app: Hono, box: BoxSource): void {
  app.get("/api/box", async (c) => {
    // One `range`, spelled exactly: a repeated or bracketed one is ambiguous, not a default.
    const params = new URL(c.req.url).searchParams;
    const given = params.getAll("range");
    const bracketed = [...params.keys()].some((k) => k.startsWith("range["));
    if (given.length > 1 || bracketed) return c.json({ error: "range must be given once" }, 400);
    const raw = given[0] ?? "7d";
    const range = BOX_RANGES.find((r) => r === raw);
    if (!range) return c.json({ error: "range must be 24h, 7d or 30d" }, 400);
    try {
      return c.json(await box(range), 200);
    } catch {
      // The reason can carry database detail: log nothing from it, say nothing of it.
      return c.json({ error: "box unavailable" }, 503);
    }
  });
}
