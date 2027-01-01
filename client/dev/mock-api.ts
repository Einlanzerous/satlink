// Dev-only mock of GET /api/overview over the synthetic seed: `bun run mock` here, then
// `SATLINK_API_URL=http://localhost:4590 bun run dev`. Not part of the production bundle
// (nothing in src/ imports it) and never talks to a real estate.
import { BOX_RANGES, OVERVIEW_ENVS, SERVICE_RANGES, type OverviewEnv } from "@satlink/shared";
import {
  EVALS_SCENARIOS,
  syntheticEvals,
  type EvalsScenario,
  LLM_SCENARIOS,
  type LlmScenario,
  PEOPLE_SCENARIOS,
  STORAGE_SCENARIOS,
  type PeopleScenario,
  syntheticOverview,
  syntheticPractices,
  type PracticesScenario,
  type StorageScenario,
} from "./seed";
import { ALERTS_SCENARIOS, syntheticAlerts, type AlertsScenario } from "./seed-alerts";
import { syntheticService } from "./seed-service";
import { BOX_SCENARIOS, syntheticBox } from "./seed-box";
import { DELIVERY_SCENARIOS, syntheticDelivery, type DeliveryScenario } from "./seed-delivery";

// Screenshots need the other states of the practices board: GET /__scenario/<name> switches it.
let scenario: PracticesScenario = "ok";
// GET /__storage/<default|levels|many> switches the Overview's storage tile the same way.
let storage: StorageScenario = "default";
let people: PeopleScenario = "default";
// GET /__llm/<value|lower_bound|stale|unreachable|...> switches the LLM usage card (client/dev/seed.ts).
let llm: LlmScenario = "value";

// GET /__evals/<value|few|empty|stale|unavailable|not_wired> switches the PR reviewer figures.
let evals: EvalsScenario = "value";

// GET /__delivery/<value|quiet|stale|unavailable|not_wired> switches the Delivery board.
let delivery: DeliveryScenario = "value";

// GET /__alerts/<configured|not_configured|empty|detection_stopped|unknown_signal> switches the Alerts board.
let alerts: AlertsScenario = "configured";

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
    if (url.pathname.startsWith("/__storage/")) {
      const name = url.pathname.slice("/__storage/".length) as StorageScenario;
      if (!STORAGE_SCENARIOS.includes(name))
        return new Response("unknown scenario", { status: 404 });
      storage = name;
      return new Response(storage);
    }
    // GET /__people/<default|zero|unavailable|not_wired> switches the active-users numbers.
    if (url.pathname.startsWith("/__people/")) {
      const name = url.pathname.slice("/__people/".length) as PeopleScenario;
      if (!PEOPLE_SCENARIOS.includes(name))
        return new Response("unknown scenario", { status: 404 });
      people = name;
      return new Response(people);
    }
    if (url.pathname.startsWith("/__llm/")) {
      const name = url.pathname.slice("/__llm/".length) as LlmScenario;
      if (!LLM_SCENARIOS.includes(name)) return new Response("unknown scenario", { status: 404 });
      llm = name;
      return new Response(llm);
    }
    if (url.pathname.startsWith("/__evals/")) {
      const name = url.pathname.slice("/__evals/".length) as EvalsScenario;
      if (!EVALS_SCENARIOS.includes(name)) return new Response("unknown scenario", { status: 404 });
      evals = name;
      return new Response(evals);
    }
    if (url.pathname.startsWith("/__delivery/")) {
      const name = url.pathname.slice("/__delivery/".length) as DeliveryScenario;
      if (!DELIVERY_SCENARIOS.includes(name))
        return new Response("unknown scenario", { status: 404 });
      delivery = name;
      return new Response(delivery);
    }
    if (url.pathname.startsWith("/__alerts/")) {
      const name = url.pathname.slice("/__alerts/".length) as AlertsScenario;
      if (!ALERTS_SCENARIOS.includes(name))
        return new Response("unknown scenario", { status: 404 });
      alerts = name;
      return new Response(alerts);
    }
    // A cookie breaks the API for the one browser context that set it, never the whole mock, so
    // browser tests can run side by side. `satlink-mock=down` answers 503; `signin` answers as the
    // edge does for a lapsed session, with a redirect to another origin.
    if (url.pathname.startsWith("/api/")) {
      const mode = /(?:^|;\s*)satlink-mock=(\w+)/.exec(request.headers.get("cookie") ?? "")?.[1];
      if (mode === "down") return Response.json({ error: "unavailable" }, { status: 503 });
      if (mode === "signin") return Response.redirect(`http://localhost:${port}/__login`, 302);
    }
    if (url.pathname === "/__login") return new Response("synthetic sign-in page");
    if (url.pathname === "/api/version") return Response.json({ version: "1.4.2" });
    // A cookie picks the state for one browser context, as for the LLM usage card below.
    const cookieEvals = /(?:^|;\s*)satlink-evals=(\w+)/.exec(
      request.headers.get("cookie") ?? "",
    )?.[1];
    const evalsNow = EVALS_SCENARIOS.find((n) => n === cookieEvals) ?? evals;
    if (url.pathname === "/api/evals") return Response.json(syntheticEvals(evalsNow));
    if (url.pathname === "/api/box") {
      const range = BOX_RANGES.find((r) => r === (url.searchParams.get("range") ?? "7d"));
      if (!range) return Response.json({ error: "bad range" }, { status: 400 });
      const picked = /(?:^|;\s*)satlink-box=(\w+)/.exec(request.headers.get("cookie") ?? "")?.[1];
      return Response.json(
        syntheticBox(
          range,
          BOX_SCENARIOS.find((n) => n === picked),
        ),
      );
    }
    if (url.pathname === "/api/delivery") {
      // A cookie picks the state for one browser context, as for the other boards.
      const cookie = /(?:^|;\s*)satlink-delivery=(\w+)/.exec(
        request.headers.get("cookie") ?? "",
      )?.[1];
      const now = DELIVERY_SCENARIOS.find((n) => n === cookie) ?? delivery;
      return Response.json(syntheticDelivery(now));
    }
    if (url.pathname === "/api/alerts") {
      // A cookie picks the state for one browser context, as for the other boards.
      const cookie = /(?:^|;\s*)satlink-alerts=(\w+)/.exec(
        request.headers.get("cookie") ?? "",
      )?.[1];
      const now = ALERTS_SCENARIOS.find((n) => n === cookie) ?? alerts;
      return Response.json(syntheticAlerts(now));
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
    // A cookie picks the LLM usage state for one browser context, so e2e tests can run side by side.
    const cookieLlm = /(?:^|;\s*)satlink-llm=(\w+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    const llmNow = LLM_SCENARIOS.find((n) => n === cookieLlm) ?? llm;
    if (service === null)
      return Response.json(
        syntheticOverview(
          env as OverviewEnv,
          new Date(),
          storage,
          people,
          scenario,
          llmNow,
          evalsNow,
        ),
      );
    const range = SERVICE_RANGES.find((r) => r === (url.searchParams.get("range") ?? "24h"));
    if (!range) return Response.json({ error: "bad range" }, { status: 400 });
    const body = syntheticService(
      decodeURIComponent(service[1] ?? ""),
      env as OverviewEnv,
      new Date(),
      people,
      range,
    );
    return body === null
      ? Response.json({ error: "not found" }, { status: 404 })
      : Response.json(body);
  },
});

console.log(`mock API on http://127.0.0.1:${port} (synthetic data)`);
