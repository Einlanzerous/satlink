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
    expect(toggle.attributes("aria-label")).toBe("Collapse navigation");
    expect(toggle.attributes("data-direction")).toBe("left");

    await toggle.trigger("click");
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.attributes("aria-label")).toBe("Expand navigation");
    expect(toggle.attributes("data-direction")).toBe("right");
    // Icon-only links keep their names.
    expect(wrapper.get("nav a").text()).toBe("Overview");

    await toggle.trigger("click");
    expect(wrapper.get("nav").classes()).not.toContain("collapsed");
    expect(toggle.attributes("aria-label")).toBe("Collapse navigation");
    expect(toggle.attributes("data-direction")).toBe("left");
  });

  test("the toggle is the last thing in the sidebar, below the nav links", async () => {
    const { wrapper } = await mountAt("/");
    const nav = wrapper.get("nav").element;
    const toggle = wrapper.get("button.toggle").element;
    const lastLink = nav.querySelectorAll("a")[NAV_ITEMS.length - 1]!;
    expect(
      lastLink.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(nav.querySelector(".foot")!.lastElementChild!.lastElementChild).toBe(toggle);
  });

  test("the theme switch and the toggle share a row, below the version line", async () => {
    const { wrapper } = await mountAt("/");
    const row = wrapper.get(".foot .controls").element;
    expect([...row.children]).toEqual([
      wrapper.get(".switch").element,
      wrapper.get("button.toggle").element,
    ]);
    expect(row.previousElementSibling).toBe(wrapper.get(".foot .version").element);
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

describe("phone overlay", () => {
  test("an open overlay makes the page inert behind a scrim; a tap on the scrim or Escape closes it", async () => {
    stubViewport(true);
    const { wrapper } = await mountAt("/");
    expect(wrapper.find("[data-testid=scrim]").exists()).toBe(false);
    expect(wrapper.get("main").attributes("inert")).toBeUndefined();

    await wrapper.get("button.toggle").trigger("click");
    expect(wrapper.get("main").attributes("inert")).toBeDefined();
    await wrapper.get("[data-testid=scrim]").trigger("click");
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    expect(wrapper.get("main").attributes("inert")).toBeUndefined();

    await wrapper.get("button.toggle").trigger("click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    expect(wrapper.get("main").attributes("inert")).toBeUndefined();
    expect(wrapper.find("[data-testid=scrim]").exists()).toBe(false);
  });

  test("a wide nav never makes the page inert", async () => {
    const { wrapper } = await mountAt("/");
    expect(wrapper.get("main").attributes("inert")).toBeUndefined();
    expect(wrapper.find("[data-testid=scrim]").exists()).toBe(false);
  });
});

describe("header controls", () => {
  test("scope and refresh render in the header and still drive the board", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      calls.push(String(url));
      return Promise.reject(new TypeError("offline"));
    });
    const { wrapper } = await mountAt("/");
    await flushPromises();
    const header = wrapper.get("header");
    expect(header.find('[aria-label="Environment"]').exists()).toBe(true);
    expect(header.find("button.refresh").exists()).toBe(true);
    expect(wrapper.get("main > div.board").find('[aria-label="Environment"]').exists()).toBe(false);

    const before = calls.length;
    await header.get("button.refresh").trigger("click");
    await flushPromises();
    expect(calls.length).toBe(before + 1);

    const dev = header
      .findAll('[aria-label="Environment"] button')
      .find((b) => b.text() === "dev")!;
    await dev.trigger("click");
    await flushPromises();
    expect(dev.attributes("aria-pressed")).toBe("true");
    expect(wrapper.get("main").text()).toContain("Dev is under development");
    expect(header.find("button.refresh").exists()).toBe(false);
  });
});

describe("header controls on other boards", () => {
  test("Practices puts updated/refresh in the header, filters stay in the board, and the slot empties on leaving", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const { router, wrapper } = await mountAt("/practices");
    await flushPromises();
    expect(wrapper.get("header").find("button.refresh").exists()).toBe(true);
    expect(wrapper.get("header").find('[aria-label="Filter repos"]').exists()).toBe(false);
    expect(wrapper.get("main").find('[aria-label="Filter repos"]').exists()).toBe(true);
    await router.push("/services");
    await flushPromises();
    expect(wrapper.get("header").find(".header-controls").exists()).toBe(false);
  });
});

describe("theme", () => {
  test("an explicit choice sets data-theme and persists; system clears it", async () => {
    const { wrapper } = await mountAt("/");
    const buttons = wrapper.findAll(".switch button");
    const byName = (name: string) =>
      buttons.find(
        (b) => b.attributes("aria-label") === `${name[0]!.toUpperCase()}${name.slice(1)} theme`,
      )!;
    // The switcher is in the sidebar, not the header, and is icons only.
    expect(wrapper.get("nav").find(".switch").exists()).toBe(true);
    expect(wrapper.get("header").find(".switch").exists()).toBe(false);
    expect(buttons.map((b) => b.attributes("aria-label"))).toEqual([
      "System theme",
      "Light theme",
      "Dark theme",
    ]);
    expect(buttons.every((b) => b.text() === "" && b.find("svg").exists())).toBe(true);

    await byName("dark").trigger("click");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("satlink-theme")).toBe("dark");
    expect(byName("dark").attributes("aria-pressed")).toBe("true");

    await byName("system").trigger("click");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem("satlink-theme")).toBeNull();
  });

  test("the saved choice is restored on load and stays usable with the sidebar collapsed", async () => {
    localStorage.setItem("satlink-theme", "light");
    const { wrapper } = await mountAt("/");
    expect(document.documentElement.dataset.theme).toBe("light");
    const light = wrapper
      .findAll(".switch button")
      .find((b) => b.attributes("aria-label") === "Light theme")!;
    expect(light.attributes("aria-pressed")).toBe("true");

    await wrapper.get("button.toggle").trigger("click");
    expect(wrapper.get("nav").classes()).toContain("collapsed");
    const dark = wrapper
      .findAll(".switch button")
      .find((b) => b.attributes("aria-label") === "Dark theme")!;
    await dark.trigger("click");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("satlink-theme")).toBe("dark");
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
      const dark = wrapper
        .findAll(".switch button")
        .find((b) => b.attributes("aria-label") === "Dark theme")!;
      await dark.trigger("click");
      expect(document.documentElement.dataset.theme).toBe("dark");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
      removeItem.mockRestore();
    }
  });
});

describe("version footer", () => {
  test("shows the version the API reports", async () => {
    vi.stubGlobal("fetch", (url: string) =>
      String(url) === "/api/version"
        ? Promise.resolve(new Response(JSON.stringify({ version: "1.2.3" }), { status: 200 }))
        : Promise.reject(new TypeError("offline")),
    );
    const { wrapper } = await mountAt("/practices");
    await flushPromises();
    expect(wrapper.find(".version").text()).toBe("Version 1.2.3");
  });

  test("a failed read says unknown, not a version", async () => {
    const { wrapper } = await mountAt("/practices");
    await flushPromises();
    expect(wrapper.find(".version").text()).toBe("Version unknown");
  });
});
