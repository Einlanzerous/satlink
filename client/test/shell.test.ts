import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

type Listener = (event: { matches: boolean }) => void;
let phone = { matches: false, listeners: new Set<Listener>() };

function stubViewport(matches: boolean) {
  const state = { matches, listeners: new Set<Listener>() };
  phone = state;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return state.matches;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => state.listeners.add(l),
    removeEventListener: (_: string, l: Listener) => state.listeners.delete(l),
  })) as unknown as typeof window.matchMedia;
}

// Resize across the breakpoint and tell the listeners, as a browser does.
function resizeTo(matches: boolean) {
  phone.matches = matches;
  phone.listeners.forEach((l) => l({ matches }));
}

beforeEach(() => {
  // The shell mounts the Overview at "/"; no test here may reach a network.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  localStorage.clear();
  stubViewport(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
});

describe("routes", () => {
  // The Overview and Practices boards are built (test/OverviewBoard.test.ts, PracticesBoard.test.ts); every other board is still a placeholder.
  for (const item of NAV_ITEMS.filter((i) => i.name !== "overview" && i.name !== "practices")) {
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
    expect(toggle.attributes("aria-label")).toBe("Navigation");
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

describe("viewport", () => {
  test("shrinking to phone width collapses an open nav; growing does not reopen it", async () => {
    const { wrapper } = await mountAt("/");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");
    resizeTo(true);
    await flushPromises();
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    resizeTo(false);
    await flushPromises();
    expect(wrapper.get("nav").classes()).toContain("collapsed");
  });

  test("removes its listeners on unmount", async () => {
    const { wrapper } = await mountAt("/");
    expect(phone.listeners.size).toBe(1);
    wrapper.unmount();
    expect(phone.listeners.size).toBe(0);
  });

  test("Escape closes the phone overlay but leaves a wide nav alone", async () => {
    stubViewport(true);
    const { wrapper } = await mountAt("/");
    await wrapper.get("button.toggle").trigger("click");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    wrapper.unmount();

    stubViewport(false);
    const wide = await mountAt("/");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wide.wrapper.get("nav").classes()).not.toContain("collapsed");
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

  test("blocked storage does not stop the app mounting; theme falls back to system", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const removeItem = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    try {
      const { wrapper } = await mountAt("/");
      expect(wrapper.find("h1").exists()).toBe(true);
      expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
      const dark = wrapper.findAll(".switch button").find((b) => b.text() === "dark")!;
      await dark.trigger("click");
      expect(document.documentElement.dataset.theme).toBe("dark");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
      removeItem.mockRestore();
    }
  });
});
