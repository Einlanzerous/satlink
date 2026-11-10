import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import App from "../src/App.vue";
import { NAV_ITEMS } from "../src/nav";
import { createAppRouter } from "../src/router";

async function mountAt(path: string) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const wrapper = mount(App, { global: { plugins: [router] } });
  return { router, wrapper };
}

function stubViewport(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  stubViewport(false);
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

describe("routes", () => {
  for (const item of NAV_ITEMS) {
    test(`${item.label} renders the NotWired placeholder`, async () => {
      const { wrapper } = await mountAt(item.path);
      expect(wrapper.find("h1").text()).toBe(item.label);
      const notWired = wrapper.find(".not-wired");
      expect(notWired.exists()).toBe(true);
      expect(notWired.text()).toContain("Not wired yet");
      expect(notWired.text()).toContain(`The ${item.label} board has no data source yet`);
    });
  }

  test("the nav lists the six boards", () => {
    expect(NAV_ITEMS.map((i) => i.label)).toEqual([
      "Overview",
      "Services",
      "Practices",
      "Evals",
      "Incident",
      "Routing",
    ]);
  });
});

describe("navigation", () => {
  test("is a labelled nav landmark with a link per board", async () => {
    const { wrapper } = await mountAt("/");
    const nav = wrapper.get("nav");
    expect(nav.attributes("aria-label")).toBe("Primary");
    expect(nav.findAll("a").map((a) => a.attributes("href"))).toEqual(NAV_ITEMS.map((i) => i.path));
  });

  test("the toggle collapses and expands it", async () => {
    const { wrapper } = await mountAt("/");
    const toggle = wrapper.get("button.toggle");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");
    expect(toggle.attributes("aria-expanded")).toBe("true");

    await toggle.trigger("click");
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.attributes("aria-label")).toBe("Expand navigation");
    // Icon-only links keep their names.
    expect(wrapper.get("nav a").text()).toBe("Overview");

    await toggle.trigger("click");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");
  });

  test("starts collapsed at phone width and collapses again after choosing a board", async () => {
    stubViewport(true);
    const { router, wrapper } = await mountAt("/");
    expect(wrapper.get("nav").classes()).toContain("collapsed");

    await wrapper.get("button.toggle").trigger("click");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");

    await router.push("/services");
    await flushPromises();
    expect(wrapper.get("nav").classes()).toContain("collapsed");
  });
});

describe("theme", () => {
  test("an explicit choice sets data-theme and persists; system clears it", async () => {
    const { wrapper } = await mountAt("/");
    const buttons = wrapper.findAll(".switch button");
    const byName = (name: string) => buttons.find((b) => b.text().toLowerCase() === name)!;

    await byName("dark").trigger("click");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("satlink-theme")).toBe("dark");
    expect(byName("dark").attributes("aria-pressed")).toBe("true");

    await byName("system").trigger("click");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("satlink-theme")).toBeNull();
  });
});
