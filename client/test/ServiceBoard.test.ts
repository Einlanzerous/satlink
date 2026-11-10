import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createMemoryHistory } from "vue-router";
import type {
  AvailabilityReading,
  AvailabilityValue,
  OverviewEnv,
  ServiceEnvBlock,
  ServiceResponse,
  TrafficPoint,
} from "@satlink/shared";
import { syntheticService } from "../dev/seed-service";
import { isService } from "../src/api/service-shape";
import ComparisonCard from "../src/components/service/ComparisonCard.vue";
import PeopleCard from "../src/components/service/PeopleCard.vue";
import ServiceKpis from "../src/components/service/ServiceKpis.vue";
import TrafficChart from "../src/components/service/TrafficChart.vue";
import { describeAvailability, formatAvailability, formatCoverage } from "../src/lib/service";
import { createAppRouter } from "../src/router";
import ServiceBoard from "../src/views/ServiceBoard.vue";
import chartSource from "../src/components/service/TrafficChart.vue?raw";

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
  sessionStorage.clear();
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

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
      props: { block: { ...block, availability: { ...block.availability, h24 } } },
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
  test("restarts always say since recreate, and a 5xx rate is never 0% without requests", () => {
    const w = mount(ServiceKpis, { props: { block: prodOf("svc-echo") } });
    expect(w.text()).not.toMatch(/\b0\s*%/);
    const alpha = mount(ServiceKpis, { props: { block: prodOf() } });
    expect(alpha.text()).toContain("since the container was last recreated");
    expect(alpha.text()).toContain("0.04");
    expect(alpha.text()).toContain("2 of 5120 requests");
  });
});

describe("the traffic chart", () => {
  const T0 = Date.parse("2026-11-10T06:00:00.000Z");
  const series = (): TrafficPoint[] =>
    Array.from({ length: 6 }, (_, i): TrafficPoint => {
      const hour = new Date(T0 + i * 3_600_000).toISOString();
      const none = { kind: "unavailable", reason: "no_samples" } as const;
      if (i === 2) return { hour, p95: none, requestRate: none, errors5xx: none };
      return {
        hour,
        p95: { kind: "value", ms: 100 + i, minutes: 60 },
        requestRate: { kind: "value", perMinute: 10 + i, minutes: 60 },
        errors5xx: { kind: "value", count: i === 3 ? 0 : i },
      };
    });

  test("a gap hour is a shaded gap in every panel: the line breaks, no bar, never a zero", () => {
    const w = mount(TrafficChart, { props: { series: series(), reportedDeploys: [] } });
    for (const metric of ["requestRate", "p95", "errors5xx"]) {
      const panel = w.get(`[data-panel="${metric}"]`);
      expect(panel.findAll("[data-gap=true]").map((g) => g.attributes("data-hour"))).toEqual([
        new Date(T0 + 2 * 3_600_000).toISOString(),
      ]);
    }
    const runs = w.get('[data-panel="requestRate"]').findAll("polyline");
    expect(runs).toHaveLength(2);
    // Slot 2 is centred at x = 200 of 480: no run has a point there, and none is at the baseline.
    for (const run of runs) {
      const points = (run.attributes("points") ?? "")
        .split(" ")
        .map((p) => p.split(",").map(Number));
      expect(points.map(([x]) => x)).not.toContain(200);
      expect(points.every(([, y]) => (y ?? 0) < 70)).toBe(true);
    }
    const bars = w.get('[data-panel="errors5xx"]').findAll("rect.bar");
    expect(bars).toHaveLength(5);
    // A measured 0 keeps a hairline: it is different from the gap, which has no bar at all.
    expect(bars.find((b) => b.attributes("data-count") === "0")?.attributes("height")).toBe("1");
  });

  test("a deploy marker is labelled as the reporter's claim, never as a deployment", () => {
    const at = new Date(T0 + 2.5 * 3_600_000).toISOString();
    const w = mount(TrafficChart, { props: { series: series(), reportedDeploys: [at] } });
    const marks = w.findAll("line.mark");
    expect(marks).toHaveLength(3);
    expect(marks[0]?.attributes("data-basis")).toBe("reported_claim");
    expect(marks[0]?.attributes("x1")).toBe(String((2.5 / 6) * 480));
    expect(w.text()).toContain("reported deploy (the reporter's claim, not observed;");
    expect(w.html()).not.toMatch(/\bdeployed\b/i);
  });

  test("a deploy outside the 24 h is not drawn", () => {
    const w = mount(TrafficChart, {
      props: { series: series(), reportedDeploys: [new Date(T0 - 1).toISOString()] },
    });
    expect(w.findAll("line.mark")).toHaveLength(0);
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

  test("People is a not_wired card naming SATL-32", () => {
    const w = mount(PeopleCard, { props: { people: fixture().people } });
    expect(w.text()).toContain("Not wired");
    expect(w.text()).toContain("SATL-32");
  });
});

describe("the board", () => {
  const answer = (name: string, env: OverviewEnv = "prod") => json(200, fixture(name, env));
  // Answers whatever env the request asks for, as the real route does.
  const byEnv = (name: string) => (url: string) =>
    Promise.resolve(answer(name, new URL(url, "http://x").searchParams.get("env") as OverviewEnv));

  test("draws a service and polls it with the encoded name and env", async () => {
    fetchMock.mockResolvedValue(answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/services/svc-alpha?env=prod");
    expect(w.get("h2").text()).toBe("svc-alpha");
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

  test("an env change aborts the request still running for the old env", async () => {
    const signals: Record<string, AbortSignal> = {};
    fetchMock.mockImplementation((url: string, init: { signal: AbortSignal }) => {
      signals[new URL(url, "http://x").searchParams.get("env") ?? ""] = init.signal;
      return new Promise(() => undefined);
    });
    const { w } = await boardAt("/services/svc-alpha");
    expect(signals.prod?.aborted).toBe(false);
    await w
      .findAll(".toggle button")
      .find((b) => b.text() === "dev")!
      .trigger("click");
    await flushPromises();
    expect(signals.prod?.aborted).toBe(true);
    expect(signals.dev?.aborted).toBe(false);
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
    expect(w.get("h2").text()).toBe("svc-alpha");
    await router.push("/services/svc-bravo");
    await flushPromises();
    expect(w.find("h2").exists()).toBe(false);
    expect(w.text()).toContain("Loading the service");
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/services/svc-bravo?env=prod");
  });

  test("a malformed answer is the unreadable state, never half a board", async () => {
    const { prod: _p, ...rest } = fixture();
    const broken = { ...rest, prod: { ...prodOf(), traffic: undefined } };
    fetchMock.mockResolvedValue(json(200, broken));
    const { w } = await boardAt("/services/svc-alpha");
    expect(w.text()).toContain("sent an answer this board cannot read");
    expect(w.find(".kpis").exists()).toBe(false);
    expect(isService(broken, "svc-alpha", "prod")).toBe(false);
    expect(isService(fixture("svc-alpha", "both"), "svc-alpha", "prod")).toBe(false);
  });

  test("a failed refresh keeps the last good data, flagged", async () => {
    fetchMock.mockResolvedValueOnce(answer("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    fetchMock.mockResolvedValue(json(503, {}));
    await w.findAll("button.refresh")[0]!.trigger("click");
    await flushPromises();
    expect(w.text()).toContain("it may be out of date");
    expect(w.get("h2").text()).toBe("svc-alpha");
  });

  test("a 401 asks for the token instead of drawing anything", async () => {
    fetchMock.mockResolvedValue(json(401, {}));
    const { w } = await boardAt("/services/svc-alpha");
    expect(w.find("form").exists()).toBe(true);
    expect(w.find(".head").exists()).toBe(false);
  });

  test("Both draws prod and dev sections; a service with no dev says so", async () => {
    fetchMock.mockImplementation(byEnv("svc-alpha"));
    const { w } = await boardAt("/services/svc-alpha");
    await w
      .findAll(".toggle button")
      .find((b) => b.text() === "both")!
      .trigger("click");
    await flushPromises();
    expect(w.findAll("section.env").map((s) => s.attributes("data-env"))).toEqual(["prod", "dev"]);
    fetchMock.mockImplementation(byEnv("svc-foxtrot"));
    const f = await boardAt("/services/svc-foxtrot");
    await f.w
      .findAll(".toggle button")
      .find((b) => b.text() === "both")!
      .trigger("click");
    await flushPromises();
    expect(f.w.text()).toContain("No dev environment is observed");
  });

  test("an all-unavailable service presents no bare number as a measurement", async () => {
    fetchMock.mockResolvedValue(answer("svc-echo"));
    const { w } = await boardAt("/services/svc-echo");
    // Walk every text node. What remains after the fixed labels and the name must hold no digit:
    // any figure here would be a number the API never measured.
    const labels =
      /svc-echo|SATL-32|\b24 h(?:ours)?\b|\b7 d\b|\b30 d\b|\b30 s\b|\d\d:\d\d:\d\d|\bp95\b|\b5xx\b|\bh2\b/g;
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
    fetchMock.mockResolvedValue(answer("svc-charlie"));
    const { w } = await boardAt("/services/svc-charlie");
    expect(w.find("[data-state=healthy]").exists()).toBe(false);
    expect(w.find('[data-tile="availability-d7"] .big').exists()).toBe(false);
  });
});

describe("review fixes", () => {
  const T0 = Date.parse("2026-11-10T06:00:00.000Z");
  const hours = (counts: Array<number | null>): TrafficPoint[] =>
    counts.map((count, i): TrafficPoint => {
      const hour = new Date(T0 + i * 3_600_000).toISOString();
      const none = { kind: "unavailable", reason: "no_samples" } as const;
      return count === null
        ? { hour, p95: none, requestRate: none, errors5xx: none }
        : {
            hour,
            p95: { kind: "value", ms: 50, minutes: 60 },
            requestRate: { kind: "value", perMinute: 5, minutes: 60 },
            errors5xx: { kind: "value", count },
          };
    });

  test("a count of 1 beside a peak of 1000 still draws a visible bar", () => {
    const w = mount(TrafficChart, { props: { series: hours([1, 1000, 0]), reportedDeploys: [] } });
    const bars = w.get('[data-panel="errors5xx"]').findAll("rect.bar");
    const h = (c: string) =>
      Number(bars.find((b) => b.attributes("data-count") === c)?.attributes("height"));
    expect(h("1")).toBeGreaterThanOrEqual(2);
    expect(h("0")).toBe(1);
  });

  test("each chart has a text alternative: peak, latest, gap hours, and a table", () => {
    const w = mount(TrafficChart, {
      props: { series: hours([3, null, 9, 4]), reportedDeploys: [] },
    });
    const svg = w.get('[data-panel="errors5xx"] svg');
    expect(svg.attributes("aria-label")).toBe(
      "5xx responses, hourly: peak 9 / hour, latest 4 / hour, 1 hour with no data.",
    );
    expect(svg.find("desc").text()).toContain("peak 9");
    const rows = w.get('[data-panel="errors5xx"]').findAll("table tr");
    expect(rows).toHaveLength(4);
    expect(rows[1]?.text()).toContain("no data");
  });

  test("gap bands carry a dashed edge in the stylesheet, not only a fill", () => {
    expect(chartSource).toMatch(/\.gap \{[^}]*stroke: var\(--text-faint\);[^}]*stroke-dasharray/);
  });

  test("the deploy legend says the mark is for the whole service", () => {
    const at = new Date(T0 + 1_800_000).toISOString();
    const w = mount(TrafficChart, { props: { series: hours([1, 2]), reportedDeploys: [at] } });
    expect(w.text()).toContain("whole service, not per environment");
  });

  test("an invalid name says so; an unknown valid name says the server has none", async () => {
    fetchMock.mockResolvedValue(json(404, {}));
    const bad = await boardAt("/services/a%2Fb");
    expect(bad.w.text()).toContain("not a valid service name");
    const unknown = await boardAt("/services/svc-nope");
    expect(unknown.w.text()).toContain("no service by this name");
  });

  test("env is read from the URL, junk falls back to prod, and the toggle writes it back", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        json(
          200,
          fixture("svc-alpha", new URL(url, "http://x").searchParams.get("env") as OverviewEnv),
        ),
      ),
    );
    const dev = await boardAt("/services/svc-alpha?env=dev");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/services/svc-alpha?env=dev");
    fetchMock.mockClear();
    await boardAt("/services/svc-alpha?env=%3Cscript%3E");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/services/svc-alpha?env=prod");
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
      props: { block: { ...block, traffic: { ...block.traffic, errorRate } } },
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
