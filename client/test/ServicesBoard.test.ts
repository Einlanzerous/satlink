import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { syntheticOverview } from "../dev/seed";
import { createAppRouter } from "../src/router";
import OverviewBoard from "../src/views/OverviewBoard.vue";
import ServicesBoard from "../src/views/ServicesBoard.vue";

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
    const { w } = await board(ServicesBoard);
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
