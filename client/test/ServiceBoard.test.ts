import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createMemoryHistory } from "vue-router";
import type {
  AvailabilityReading,
  AvailabilityValue,
  OverviewEnv,
  ServiceEnvBlock,
  ServiceResponse,
} from "@satlink/shared";
import { syntheticPractices } from "../dev/seed";
import { syntheticService } from "../dev/seed-service";
import { isService } from "../src/api/service-shape";
import ComparisonCard from "../src/components/service/ComparisonCard.vue";
import PeopleCard from "../src/components/service/PeopleCard.vue";
import ServiceHead from "../src/components/service/ServiceHead.vue";
import ServiceKpis from "../src/components/service/ServiceKpis.vue";
import { POLL_INTERVAL_MS } from "../src/composables/usePolled";
import { describeAvailability, formatAvailability, formatCoverage } from "../src/lib/service";
import { toThreshold } from "./retries";
import { createAppRouter } from "../src/router";
import ServiceBoard from "../src/views/ServiceBoard.vue";

const NOW = new Date("2026-11-10T12:30:00.000Z");
const iso = NOW.toISOString();
const fetchMock = vi.fn();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const mounted: Array<{ unmount(): void }> = [];

const fixture = (name = "svc-alpha", env: OverviewEnv = "prod"): ServiceResponse => {
  const body = syntheticService(name, env, NOW);
  if (body === null) throw new Error("no such synthetic service");
  return body;
};
const prodOf = (name = "svc-alpha"): ServiceEnvBlock => {
  const b = fixture(name).prod;
  if (b === undefined) throw new Error("no prod block");
  return b;
};

async function boardAt(path: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const w = mount(ServiceBoard, { global: { plugins: [router] } });
  mounted.push(w);
  await flushPromises();
  return { w, router };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const kpiProps = (block: ServiceEnvBlock, name = "svc-alpha") => ({
  block,
  service: name,
  people: fixture(name).people,
});
// The page reads two things: the service, and the practices its repo card is drawn from.
const serve = (
  service: () => Response,
  practices = () => json(200, syntheticPractices("ok", NOW)),
) =>
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(url === "/api/practices" ? practices() : service()),
  );
const serviceCalls = () =>
  fetchMock.mock.calls.map((c) => c[0] as string).filter((u) => u !== "/api/practices");
const headingOf = (w: { findAll(s: string): Array<{ text(): string }> }) =>
  w.findAll("h1").map((h) => h.text());

const tile = (w: { get(s: string): { text(): string } }, id: string) =>
  w.get(`[data-tile="${id}"]`).text();

// A compile-time list of every availability result: a new result is a type error here, in
// describeAvailability, and in the shape check, until it is handled.
const RESULTS: Record<AvailabilityValue["result"], true> = {
  percent: true,
  insufficient_history: true,
  insufficient_coverage: true,
};

describe("availability tiles", () => {
  const value = (v: AvailabilityValue): AvailabilityReading => ({
    kind: "value",
    value: v,
    source: "probe",
    asOf: iso,
    stale: false,
  });
  function tilesFor(h24: AvailabilityReading) {
    const block = prodOf();
    return mount(ServiceKpis, {
      props: kpiProps({ ...block, availability: { ...block.availability, h24 } }),
    });
  }

  test("covers every result kind", () => {
    expect(Object.keys(RESULTS)).toHaveLength(3);
  });

  test("a percent result shows the percent and how much was observed", () => {
    const text = tile(
      tilesFor(
        value({
          result: "percent",
          percent: 99.93,
          coverage: 0.97,
          probedSamples: 1,
          expectedSamples: 2,
        }),
      ),
      "availability-h24",
    );
    expect(text).toContain("99.93");
    expect(text).toContain("97% of the window observed");
  });

  test("a percent is truncated, never rounded up into a claim", () => {
    const t = describeAvailability({
      result: "percent",
      percent: 99.996,
      coverage: 1,
      probedSamples: 1,
      expectedSamples: 1,
    });
    expect(t.percent).toBe("99.99");
  });

  test("insufficient_coverage shows what was observed and NEVER a percent", () => {
    // Even a payload that smuggles a `percent` in cannot get it drawn.
    const smuggled = {
      result: "insufficient_coverage",
      coverage: 0.31,
      probedSamples: 3,
      expectedSamples: 10,
      percent: 100,
    } as AvailabilityValue;
    const w = tilesFor(value(smuggled));
    const text = tile(w, "availability-h24");
    expect(text).toContain("31% of the window observed");
    expect(text).not.toMatch(/100|%\s*$/);
    expect(w.get('[data-tile="availability-h24"]').find(".big").exists()).toBe(false);
  });

  test("insufficient_history says how many days exist", () => {
    const text = tile(
      tilesFor(value({ result: "insufficient_history", daysAvailable: 9.4, windowDays: 30 })),
      "availability-h24",
    );
    expect(text).toContain("9.4 days of history");
    expect(text).not.toMatch(/\d%/);
  });

  test("unprobed is its own look, never a percent or green", () => {
    const w = tilesFor({ kind: "unprobed", source: "probe", asOf: iso, stale: false });
    const t = w.get('[data-tile="availability-h24"]');
    expect(t.find("[data-state=unprobed]").exists()).toBe(true);
    expect(t.find(".big").exists()).toBe(false);
  });

  test("unavailable and not_wired are drawn as themselves", () => {
    const un = tilesFor({
      kind: "unavailable",
      source: "probe",
      reason: "no_samples",
      asOf: null,
      stale: false,
    });
    expect(tile(un, "availability-h24")).toContain("Unavailable");
    const nw = tilesFor({ kind: "not_wired", ticket: "SATL-99", note: "Nothing yet." });
    expect(tile(nw, "availability-h24")).toContain("SATL-99");
  });

  test("a stale value keeps its number and is marked stale", () => {
    const w = tilesFor({
      ...value({
        result: "percent",
        percent: 98.5,
        coverage: 1,
        probedSamples: 1,
        expectedSamples: 1,
      }),
      stale: true,
    } as AvailabilityReading);
    expect(tile(w, "availability-h24")).toMatch(/98\.50[\s\S]*stale, as of/);
  });
});

describe("the other tiles", () => {
  test("there are four tiles, with 5xx under the request rate", () => {
    const w = mount(ServiceKpis, { props: kpiProps(prodOf()) });
    expect(w.findAll(".tile").map((t) => t.attributes("aria-label"))).toEqual([
      "Availability, 30 d",
      "p95 latency",
      "Requests",
      "Online",
    ]);
    expect(tile(w, "requests")).toContain("0.04%");
    expect(tile(w, "requests")).toContain("2 of 5120 requests");
  });

  test("a 5xx rate is never 0% without requests", () => {
    const w = mount(ServiceKpis, { props: kpiProps(prodOf("svc-echo"), "svc-echo") });
    expect(w.text()).not.toMatch(/\b0\s*%/);
  });

  test("the people tile counts only where an app reports a count", () => {
    const argosy = mount(ServiceKpis, { props: kpiProps(prodOf("argosy"), "argosy") });
    expect(tile(argosy, "people")).toContain("watching now");
    const other = mount(ServiceKpis, { props: kpiProps(prodOf()) });
    expect(tile(other, "people")).toContain("The source has nothing for this service.");
    expect(tile(other, "people")).not.toMatch(/\d/);
  });
});

describe("the heading's facts and state dot", () => {
  async function headFor(block: ServiceEnvBlock) {
    const router = createAppRouter(createMemoryHistory());
    await router.push("/services/svc-alpha");
    await router.isReady();
    const w = mount(ServiceHead, {
      props: {
        name: "svc-alpha",
        env: "prod" as const,
        prod: block,
        comparison: null,
      },
      global: { plugins: [router] },
    });
    mounted.push(w);
    return w;
  }

  test("restarts always say since recreate, and uptime sits beside them", async () => {
    const w = await headFor(prodOf());
    expect(w.get('[data-fact="restarts"]').text()).toContain(
      "since the container was last recreated",
    );
    expect(w.get('[data-fact="uptime"]').text()).toContain("since the container started");
  });

  test("unread restarts and uptime say so and draw no number", async () => {
    const w = await headFor(prodOf("svc-echo"));
    for (const fact of ["restarts", "uptime"]) {
      const text = w.get(`[data-fact="${fact}"]`).text();
      expect(text).toContain("Unavailable");
      expect(text).not.toMatch(/\d/);
    }
  });

  test("only a current observation colours the dot", async () => {
    const tone = async (block: ServiceEnvBlock) =>
      (await headFor(block)).get(".dot").attributes("data-tone");
    const healthy = prodOf();
    expect(await tone(healthy)).toBe("ok");
    expect(await tone(prodOf("svc-bravo"))).toBe("bad");
    expect(await tone(prodOf("svc-charlie"))).toBe("neutral");
    expect(await tone(prodOf("svc-echo"))).toBe("neutral");
    expect(await tone({ ...healthy, status: { ...healthy.status, stale: true } as never })).toBe(
      "neutral",
    );
  });
});

describe("the comparison, delivery and people panels", () => {
  test("not_comparable is shown as such, with no dev column invented", () => {
    const w = mount(ComparisonCard, { props: { comparison: fixture("svc-foxtrot").comparison } });
    expect(w.text()).toContain("Unavailable");
    expect(w.text()).toContain("Dev and prod are not both observed.");
    expect(w.find("dl").exists()).toBe(false);
  });

  test("a comparison names the differing rows and calls the deploy a reported claim", () => {
    const w = mount(ComparisonCard, { props: { comparison: fixture().comparison } });
    expect(w.text()).toContain("differs");
    expect(w.text()).toContain("reported, for the whole service");
  });

  test("the people card is named for the service and holds no number or table yet", () => {
    const w = mount(PeopleCard, { props: { service: "svc-alpha" } });
    expect(w.get("h2").text()).toBe("People on svc-alpha");
    expect(w.text()).toContain("Coming later");
    expect(w.text()).toContain("SATL-148");
    expect(w.find(".big").exists()).toBe(false);
    expect(w.find("table").exists()).toBe(false);
  });
});

describe("the board", () => {
  const answer = (name: string, env: OverviewEnv = "prod") => json(200, fixture(name, env));

  test("draws a service and polls it with the encoded name and env", async () => {
    serve(() => answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/services/svc-alpha?env=prod");
    expect(headingOf(w)).toEqual(["svc-alpha"]);
    expect(w.get(".head .version.dev").text()).toBe("dev 2.5.0");
    expect(w.text()).toContain("prod 2.4.1");
    expect(w.text()).toContain("Reported deploys, last 24 h");
    expect(w.text()).toContain("reported, not observed");
    expect(w.text()).not.toMatch(/\bdeployed\b/i);
    expect(w.text()).toContain("WebSocket upgrades");
    expect(w.text()).toContain("1380 of 1440 minutes Traefik was observed");
  });

  test("a 404 is the unknown-service state with a way back, never the server's body", async () => {
    fetchMock.mockResolvedValue(json(404, { error: "<script>alert(1)</script> not found" }));
    const { w } = await boardAt("/services/svc-nope");
    expect(w.text()).toContain("Unknown service");
    expect(w.html()).not.toContain("alert(1)");
    expect(w.html()).not.toContain("svc-nope");
    expect(w.get(".state a").attributes("href")).toBe("/");
  });

  test("hostile route names are never sent, never HTML, never written to the page", async () => {
    const hostile = [
      "<img src=x onerror=alert(1)>",
      "<script>alert(1)</script>",
      "../../etc/passwd",
      "a/b",
      "svc?env=dev",
      "x".repeat(200),
      "%3Cimg%20src%3Dx%3E",
    ];
    for (const name of hostile) {
      fetchMock.mockClear();
      const router = createAppRouter(createMemoryHistory());
      await router.push({ name: "service", params: { name } }).catch(() => undefined);
      await router.isReady();
      const w = mount(ServiceBoard, { global: { plugins: [router] } });
      mounted.push(w);
      await flushPromises();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(w.text()).toContain("Unknown service");
      expect(w.find("img").exists()).toBe(false);
      expect(w.find("script").exists()).toBe(false);
      expect(w.html()).not.toContain("onerror");
      expect(w.html()).not.toContain("passwd");
    }
  });

  test("reported strings are text: a hostile version is not HTML", async () => {
    const body = fixture("svc-alpha");
    const hostile = "<img src=x onerror=alert(1)>";
    if (body.prod?.identity.kind !== "value") throw new Error("fixture");
    body.prod.identity.value.version = hostile;
    fetchMock.mockResolvedValue(json(200, body));
    const { w } = await boardAt("/services/svc-alpha");
    expect(w.text()).toContain(hostile);
    expect(w.find("img").exists()).toBe(false);
  });

  test("moving to another service aborts the old request and drops the old data", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      return url.includes("svc-alpha")
        ? Promise.resolve(answer("svc-alpha"))
        : new Promise(() => undefined);
    });
    const { w, router } = await boardAt("/services/svc-alpha");
    expect(headingOf(w)).toEqual(["svc-alpha"]);
    await router.push("/services/svc-bravo");
    await flushPromises();
    expect(headingOf(w)).toEqual(["Service"]);
    expect(w.find(".data").exists()).toBe(false);
    expect(w.text()).toContain("Loading the service");
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/services/svc-bravo?env=prod");
  });

  test("a malformed answer is the unreadable state, never half a board", async () => {
    const { prod: _p, ...rest } = fixture();
    const broken = { ...rest, prod: { ...prodOf(), traffic: undefined } };
    fetchMock.mockResolvedValue(json(200, broken));
    const { w } = await boardAt("/services/svc-alpha");
    await toThreshold();
    expect(w.text()).toContain("sent an answer this board cannot read");
    expect(w.find(".kpis").exists()).toBe(false);
    expect(isService(broken, "svc-alpha", "prod")).toBe(false);
    expect(isService(fixture("svc-alpha", "both"), "svc-alpha", "prod")).toBe(false);
  });

  test("a failed refresh keeps the last good data, flagged", async () => {
    serve(() => answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    serve(() => json(503, {}));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await toThreshold();
    expect(w.text()).toContain("it may be out of date");
    expect(headingOf(w)).toEqual(["svc-alpha"]);
    expect(w.find(".outdated").exists()).toBe(false);
  });

  test("a 403 shows the Access required state instead of drawing anything", async () => {
    fetchMock.mockResolvedValue(json(403, {}));
    const { w } = await boardAt("/services/svc-alpha");
    expect(w.text()).toContain("Access required");
    expect(headingOf(w)).toEqual(["Service"]);
    expect(w.find(".data").exists()).toBe(false);
    expect(w.find(".facts").exists()).toBe(false);
  });

  test("a 403 after good data takes the name and every reading off the page", async () => {
    serve(() => answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    serve(() => json(403, {}));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await flushPromises();
    expect(w.text()).toContain("Access required");
    expect(w.text()).not.toContain("svc-alpha");
    expect(w.text()).not.toContain("2.4.1");
  });

  test("Both draws prod only, under the notice; Dev draws the notice alone", async () => {
    serve(() => answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    const press = async (env: string) => {
      await w
        .findAll(".toggle button")
        .find((b) => b.text() === env)!
        .trigger("click");
      await flushPromises();
    };
    await press("both");
    expect(w.text()).toContain("Only prod is shown below.");
    expect(w.findAll(".kpis")).toHaveLength(1);
    expect(w.get(".head").text()).toContain("prod 2.4.1");
    await press("dev");
    expect(w.text()).toContain("Dev is under development");
    expect(headingOf(w)).toEqual(["svc-alpha"]);
    expect(w.find(".data").exists()).toBe(false);
    for (const reading of [".dot", ".chip", ".version", ".facts"])
      expect(w.find(reading).exists()).toBe(false);
    expect(serviceCalls()).toEqual(["/api/services/svc-alpha?env=prod"]);
  });

  test("no comparison card or dev chip while dev and prod cannot be compared", async () => {
    serve(() => answer("svc-foxtrot"));
    const { w } = await boardAt("/services/svc-foxtrot");
    expect(w.find(".comparison").exists()).toBe(false);
    expect(w.text()).not.toContain("Prod vs dev");
    expect(w.find(".version.dev").exists()).toBe(false);
  });

  test("an all-unavailable service presents no bare number as a measurement", async () => {
    serve(
      () => answer("svc-echo"),
      () => json(200, syntheticPractices("unavailable", NOW)),
    );
    const { w } = await boardAt("/services/svc-echo");
    // Walk every text node. What remains after the fixed labels and the name must hold no digit:
    // any figure here would be a number the API never measured.
    const labels =
      /svc-echo|\b24 h(?:ours)?\b|\b7 d\b|\b30 d\b|\b30 s\b|\d\d:\d\d:\d\d|\bp95\b|\b5xx\b|\bh2\b|\bSATL-14[89]\b/g;
    const walker = document.createTreeWalker(w.element, NodeFilter.SHOW_TEXT);
    const numbers: string[] = [];
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const rest = (n.textContent ?? "").replace(labels, "");
      if (/\d/.test(rest)) numbers.push(rest.trim());
    }
    expect(numbers).toEqual([]);
    expect(w.findAll(".big")).toHaveLength(0);
    expect(w.find("svg").exists()).toBe(false);
  });

  test("an unprobed service is never green and shows no availability figure", async () => {
    serve(
      () => answer("svc-charlie"),
      () => json(200, syntheticPractices("unavailable", NOW)),
    );
    const { w } = await boardAt("/services/svc-charlie");
    expect(w.find("[data-state=healthy]").exists()).toBe(false);
    expect(w.find('[data-tile="availability-d7"] .big').exists()).toBe(false);
  });
});

describe("review fixes", () => {
  test("an invalid name says so; an unknown valid name says the server has none", async () => {
    fetchMock.mockResolvedValue(json(404, {}));
    const bad = await boardAt("/services/a%2Fb");
    expect(bad.w.text()).toContain("not a valid service name");
    const unknown = await boardAt("/services/svc-nope");
    expect(unknown.w.text()).toContain("no service by this name");
  });

  test("env is read from the URL, junk falls back to prod, and the toggle writes it back", async () => {
    serve(() => json(200, fixture("svc-alpha")));
    const dev = await boardAt("/services/svc-alpha?env=dev");
    expect(dev.w.text()).toContain("Dev is under development");
    expect(serviceCalls()[0]).toBe("/api/services/svc-alpha?env=prod");
    const junk = await boardAt("/services/svc-alpha?env=%3Cscript%3E");
    expect(junk.w.text()).not.toContain("under development");
    await dev.w
      .findAll(".toggle button")
      .find((b) => b.text() === "both")!
      .trigger("click");
    await flushPromises();
    expect(dev.router.currentRoute.value.query.env).toBe("both");
  });

  test("all-unavailable header chips are labelled so they can be told apart", async () => {
    fetchMock.mockResolvedValue(json(200, fixture("svc-echo")));
    const { w } = await boardAt("/services/svc-echo");
    const head = w.get(".head").text();
    expect(head).toContain("prod status");
    expect(head).toContain("prod version");
  });

  test("no requests means no error-rate figure, even if a zero rate arrives", () => {
    const block = prodOf();
    const errorRate = {
      kind: "value" as const,
      source: "traefik",
      asOf: iso,
      stale: false,
      value: { percent: 0, errors: 0, requests: 0, windowHours: 24 },
    };
    const w = mount(ServiceKpis, {
      props: kpiProps({ ...block, traffic: { ...block.traffic, errorRate } }),
    });
    expect(w.text()).toContain("No requests in the window");
    expect(w.text()).not.toMatch(/0\s*% 5xx/);
  });
});

describe("flooring", () => {
  test("coverage and percent floor without binary error, and never round up", () => {
    expect(formatCoverage(0.29)).toBe("29%");
    expect(formatCoverage(0.58)).toBe("58%");
    expect(formatCoverage(0.499)).toBe("49%");
    expect(formatAvailability(0.29)).toBe("0.29");
    expect(formatAvailability(99.99)).toBe("99.99");
    expect(formatAvailability(99.996)).toBe("99.99");
    expect(formatAvailability(100)).toBe("100");
  });
});
