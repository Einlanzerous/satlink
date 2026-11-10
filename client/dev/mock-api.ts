// Dev-only mock of GET /api/overview over the synthetic seed: `bun run mock` here, then
// `SATLINK_API_URL=http://localhost:4590 bun run dev`. Not part of the production bundle
// (nothing in src/ imports it) and never talks to a real estate.
import { OVERVIEW_ENVS, type OverviewEnv } from "@satlink/shared";
import { syntheticOverview, syntheticPractices, type PracticesScenario } from "./seed";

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
    if (url.pathname !== "/api/overview") return new Response("not found", { status: 404 });
    const env = url.searchParams.get("env") ?? "prod";
    if (!OVERVIEW_ENVS.includes(env as OverviewEnv)) {
      return Response.json({ error: "bad env" }, { status: 400 });
    }
    return Response.json(syntheticOverview(env as OverviewEnv));
  },
});

console.log(`mock API on http://127.0.0.1:${port} (synthetic data)`);
