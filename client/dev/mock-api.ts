// Dev-only mock of GET /api/overview over the synthetic seed: `bun run mock` here, then
// `SATLINK_API_URL=http://localhost:4590 bun run dev`. Not part of the production bundle
// (nothing in src/ imports it) and never talks to a real estate.
import { OVERVIEW_ENVS, type OverviewEnv } from "@satlink/shared";
import { syntheticOverview, syntheticPractices, type PracticesScenario } from "./seed";
import { syntheticService } from "./seed-service";

// Screenshots need the other states of the practices board: GET /__scenario/<name> switches it.
let scenario: PracticesScenario = "ok";

const port = Number(process.env.MOCK_PORT ?? 4590);

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__scenario/")) {
      scenario = url.pathname.slice("/__scenario/".length) as PracticesScenario;
      return new Response(scenario);
    }
    if (url.pathname === "/api/practices") return Response.json(syntheticPractices(scenario));
    const service = /^\/api\/services\/([^/]+)$/.exec(url.pathname);
    if (url.pathname !== "/api/overview" && service === null) {
      return new Response("not found", { status: 404 });
    }
    const env = url.searchParams.get("env") ?? "prod";
    if (!OVERVIEW_ENVS.includes(env as OverviewEnv)) {
      return Response.json({ error: "bad env" }, { status: 400 });
    }
    if (service === null) return Response.json(syntheticOverview(env as OverviewEnv));
    const body = syntheticService(decodeURIComponent(service[1] ?? ""), env as OverviewEnv);
    return body === null
      ? Response.json({ error: "not found" }, { status: 404 })
      : Response.json(body);
  },
});

console.log(`mock API on http://127.0.0.1:${port} (synthetic data)`);
