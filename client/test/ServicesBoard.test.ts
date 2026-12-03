import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { syntheticOverview } from "../dev/seed";
import { createAppRouter } from "../src/router";
import OverviewBoard from "../src/views/OverviewBoard.vue";
import ServicesBoard from "../src/views/ServicesBoard.vue";
import { toThreshold } from "./retries";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn();
const mounted: { unmount: () => void }[] = [];

// `count` services, named in the order the server would send them.
function overview(count: number) {
  const seed = syntheticOverview("prod");
  const row = seed.services[0]!;
  return {
    ...seed,
    services: Array.from({ length: count }, (_, i) => ({
      ...row,
      name: `svc-${String(i + 1).padStart(2, "0")}`,
    })),
  };
}

async function board(component: typeof ServicesBoard | typeof OverviewBoard) {
  const router = createAppRouter(createMemoryHistory());
  await router.push("/services");
  await router.isReady();
  const w = mount(component, { global: { plugins: [router] } });
  mounted.push(w);
  await flushPromises();
  return { router, w };
}

const names = (w: Awaited<ReturnType<typeof board>>["w"]) =>
  w.findAll("tbody th a").map((a) => a.text());

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.unstubAllGlobals();
});

describe("Services page", () => {
  test("lists every service, each linking to its drill-down", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, overview(13))));
    const { w } = await board(ServicesBoard);
    expect(names(w)).toHaveLength(13);
    expect(w.text()).toContain("13 of 13 services");
    expect(w.get("tbody th a").attributes("href")).toBe("/services/svc-01");
  });

  test("search narrows by name, whatever the case, and says when nothing matches", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, overview(13))));
    const { w } = await board(ServicesBoard);
    const input = w.get('input[aria-label="Search services"]');
    await input.setValue(" SVC-1 ");
    expect(names(w)).toEqual(["svc-10", "svc-11", "svc-12", "svc-13"]);
    expect(w.text()).toContain("4 of 13 services");
    await input.setValue("nothing");
    expect(w.find("table").exists()).toBe(false);
    expect(w.text()).toContain("No service matches “nothing”.");
  });

  test("Enter opens the only match, and nothing while the match is ambiguous or composing", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, overview(13))));
    const { router, w } = await board(ServicesBoard);
    const input = w.get("input");
    await input.setValue("svc-1");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/services");
    await input.setValue("svc-07");
    await input.trigger("keydown", { key: "Enter", isComposing: true });
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/services");
    await input.trigger("keydown", { key: "Enter" });
    // The drill-down loads on demand, so the navigation settles after its chunk.
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe("/services/svc-07"));
  });

  test("a server error draws words and no list", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(503, {})));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { w } = await board(ServicesBoard);
    await toThreshold();
    vi.useRealTimers();
    expect(w.get("[role='alert']").text()).toContain("The Satlink server reported an error.");
    expect(w.find("table").exists()).toBe(false);
    expect(w.find("input").exists()).toBe(false);
  });

  test("a 403 shows the Access required state", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(403, {})));
    const { w } = await board(ServicesBoard);
    expect(w.text()).toContain("Access required");
    expect(w.find("table").exists()).toBe(false);
  });
});

describe("the detailed table", () => {
  const cellsOf = (w: Awaited<ReturnType<typeof board>>["w"], name: string) => {
    const row = w.findAll("tbody tr").find((r) => r.get("a").text() === name)!;
    return (selector: string) => row.get(selector);
  };
  const cellsOfBoard = async (
    component: typeof ServicesBoard | typeof OverviewBoard,
    name: string,
  ) => cellsOf((await board(component)).w, name);
  const seeded = () =>
    fetchMock.mockImplementation(() => Promise.resolve(json(200, syntheticOverview("prod"))));

  test("the Services page adds commit, requests, restarts and uptime, captioned in the headers", async () => {
    seeded();
    const { w } = await board(ServicesBoard);
    expect(w.findAll("thead th").map((th) => th.text())).toEqual([
      "Service",
      "Prod version",
      "p95 Traefik-routed only",
      "Requests Traefik-routed only",
      "Restarts since recreate",
      "Uptime",
      "24 h",
    ]);
    const alpha = cellsOf(w, "svc-alpha");
    expect(alpha(".sha").text()).toBe("a1b2c3d");
    expect(alpha(".rate").text()).toBe("37.5 / min");
    expect(alpha(".restarts").text()).toBe("0");
    expect(alpha(".uptime").text()).toBe("8 d");
    expect(w.get(".footnote").text()).toContain("mean of the last 60 min");
    expect(w.get(".footnote").text()).toContain("since the container was last recreated");
  });

  test("an unprobed service prints no sentence under its label, on either board", async () => {
    seeded();
    for (const component of [ServicesBoard, OverviewBoard]) {
      const { w } = await board(component);
      const row = w.findAll("tbody tr").find((r) => r.get("a").text() === "svc-charlie")!;
      const status = row.get(".status-line");
      expect(status.text()).toContain("Unprobed");
      expect(status.find(".detail").exists()).toBe(false);
      expect(status.findAll("button")).toHaveLength(1);
      expect(status.find("svg").exists()).toBe(false);
      expect(row.find(".chip[data-state='unprobed']").exists()).toBe(true);
      expect(status.get('[role="tooltip"]').text()).toBe("No health endpoint is registered.");
      expect(row.find("[data-state=healthy]").exists()).toBe(false);
    }
  });

  test("a measured zero is a 0, and a gap is its label with the reason in a tooltip, on either board", async () => {
    seeded();
    expect((await cellsOfBoard(ServicesBoard, "svc-delta"))(".rate").text()).toBe("0 / min");
    const reason = "No sample in the last 24 hours.";
    for (const component of [ServicesBoard, OverviewBoard]) {
      const echo = await cellsOfBoard(component, "svc-echo");
      const cells =
        component === ServicesBoard ? [".p95", ".rate", ".restarts", ".uptime"] : [".p95"];
      expect(echo(".status-line").find(".detail").exists()).toBe(false);
      for (const cell of cells) {
        const td = echo(cell);
        expect(td.get(".label").text()).toBe("Unavailable");
        expect(td.find(".detail").exists()).toBe(false);
        expect(td.attributes("title")).toBeUndefined();
        expect(td.get('[role="tooltip"]').text()).toBe(reason);
        expect(td.get("button").attributes("aria-describedby")).toBe(
          td.get('[role="tooltip"]').attributes("id"),
        );
        expect(td.text()).not.toMatch(/\d+ (\/ min|[dhs]\b)|^0/);
      }
    }
  });

  test("two cells that fail for different reasons each say their own, in their own tooltip", async () => {
    const body = syntheticOverview("prod");
    const row = body.services.find((s) => s.name === "svc-echo")!;
    row.prod!.startedAt = {
      kind: "unavailable",
      source: "docker",
      reason: "not_in_source",
      asOf: null,
      stale: false,
    };
    fetchMock.mockImplementation(() => Promise.resolve(json(200, body)));
    const { w } = await board(ServicesBoard);
    const echo = cellsOf(w, "svc-echo");
    expect(echo(".uptime").get('[role="tooltip"]').text()).toContain("nothing for this service");
    expect(echo(".restarts").get('[role="tooltip"]').text()).toBe(
      "No sample in the last 24 hours.",
    );
  });

  test("the Overview's card has none of it", async () => {
    seeded();
    const { w } = await board(OverviewBoard);
    expect(w.findAll("thead th")).toHaveLength(4);
    expect(w.find("td.extra").exists()).toBe(false);
    expect(w.find(".sha").exists()).toBe(false);
    expect(w.find("tbody td .detail").exists()).toBe(false);
  });
});

describe("the Overview's services card", () => {
  test.each([
    [13, 10],
    [4, 4],
  ])("with %i services shows %i and links to all of them", async (total, shown) => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, overview(total))));
    const { w } = await board(OverviewBoard);
    expect(names(w)).toHaveLength(shown);
    expect(w.get(".more").text()).toContain(`Showing ${shown} of ${total} · sorted by attention`);
    const all = w.get(".more a");
    expect(all.text()).toBe(`View all ${total} →`);
    expect(all.attributes("href")).toBe("/services");
  });
});
