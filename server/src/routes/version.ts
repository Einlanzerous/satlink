import type { Hono } from "hono";
import type { BuildIdentity } from "../lib/build-identity.js";

// `GET /api/version`: the running build's version, for the app footer and for tooling.
// Same source as `/healthz` (`resolveBuildIdentity`, set at image build), so the two cannot
// disagree; a build with no usable version reports `dev`, never a guess. The sha stays on
// `/healthz` only: this route is behind the Access gate (app.ts) and says the version alone.
export function mountVersion(app: Hono, identity: BuildIdentity): void {
  app.get("/api/version", (c) => c.json({ version: identity.version }, 200));
}
