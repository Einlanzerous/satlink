// A lazy route that will not load: the server is asked before the page is loaded afresh.
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import App from "../src/App.vue";
import { blockedNavigation, createAppRouter, heldNavigation } from "../src/router";

const CSS = "Unable to preload CSS for /assets/PracticesBoard-abc.css";
const MESSAGES = [
  "Failed to fetch dynamically imported module: /assets/a.js",
  "error loading dynamically imported module: /assets/a.js",
  "Importing a module script failed.",
  CSS,
];

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const version = () => json(200, { version: "1.2.3" });
const down = () => Promise.reject(new TypeError("offline"));

const assign = vi.fn();
const fetchMock = vi.fn();
const mounted: Array<{ unmount(): void }> = [];
let probe: () => Response | Promise<Response>;
const probes = () => fetchMock.mock.calls.filter((c) => c[0] === "/api/version").length;

function routerWith(message = CSS) {
  const router = createAppRouter(createMemoryHistory());
  const load = vi.fn(() => Promise.reject(new Error(message)));
  router.addRoute({ name: "broken", path: "/broken", component: load });
  router.addRoute({ name: "fine", path: "/fine", component: { render: () => null } });
  const go = async (path: string) => {
    await router.push(path).catch(() => undefined);
    await flushPromises();
  };
  return { router, load, go, held: heldNavigation(router)!, blocked: blockedNavigation(router)! };
}

async function after(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.name = "";
  vi.spyOn(window.location, "assign").mockImplementation(assign);
  vi.stubGlobal("fetch", fetchMock);
  probe = down;
  fetchMock.mockImplementation((url: string) =>
    url === "/api/version" ? Promise.resolve().then(probe) : new Promise(() => undefined),
  );
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  // A held navigation listens on the window until it is answered.
  probe = version;
  window.dispatchEvent(new Event("online"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  assign.mockReset();
});

describe("a chunk that fails to load", () => {
  test.each(MESSAGES)("is held while the server is silent: %s", async (message) => {
    const { go, held } = routerWith(message);
    await go("/broken");
    for (const delay of [2_000, 5_000, 10_000]) {
      expect(held.value).toBeNull();
      await after(delay);
    }
    expect(probes()).toBe(4);
    expect(held.value).toBe("network");
    expect(assign).not.toHaveBeenCalled();
    probe = () => json(503);
    await after(30_000);
    expect(held.value).toBe("server");
    expect(assign).not.toHaveBeenCalled();
    probe = version;
    await after(30_000);
    expect(assign.mock.calls).toEqual([["/broken"]]);
    expect(held.value).toBeNull();
  });

  test.each([
    ["a redirect", () => ({ type: "opaqueredirect", status: 0, ok: false }) as unknown as Response],
    ["a 403", () => json(403)],
    ["a 404", () => json(404)],
    ["a page that is not the version", () => new Response("<html>")],
  ])("loads the page at once on %s", async (_, answer) => {
    probe = answer;
    const { go } = routerWith();
    await go("/broken");
    expect(assign.mock.calls).toEqual([["/broken"]]);
  });

  test("asks again at once when the browser comes back online", async () => {
    const { go } = routerWith();
    await go("/broken");
    probe = version;
    window.dispatchEvent(new Event("online"));
    await flushPromises();
    expect(assign.mock.calls).toEqual([["/broken"]]);
  });

  test("any other error is left alone", async () => {
    const { go } = routerWith("boom");
    await go("/broken");
    expect(probes()).toBe(0);
  });

  test("a later choice replaces the target and takes the same path, even to a built page", async () => {
    const { router, go } = routerWith();
    await go("/fine");
    await go("/broken");
    await go("/alerts");
    expect(router.currentRoute.value.path).toBe("/fine");
    probe = version;
    await after(30_000);
    expect(assign.mock.calls).toEqual([["/alerts"]]);
  });

  test("choosing the page already shown drops the held target", async () => {
    const { go, held } = routerWith();
    await go("/fine");
    await go("/broken");
    for (const delay of [2_000, 5_000, 10_000]) await after(delay);
    expect(held.value).toBe("network");
    await go("/fine");
    expect(held.value).toBeNull();
    probe = version;
    await after(60_000);
    expect(assign).not.toHaveBeenCalled();
  });

  test("one load per path until it renders", async () => {
    probe = version;
    window.name = "satlink:chunk-reload:/broken";
    // The document after the load: the same path fails again, and is not loaded again.
    const second = routerWith();
    await second.go("/broken");
    expect(second.blocked.value).toBe("/broken");
    await second.go("/broken");
    expect(second.blocked.value).toBe("/broken");
    expect(assign).not.toHaveBeenCalled();
    expect(window.name).toBe("satlink:chunk-reload:/broken");
    // Another path may still be loaded.
    await second.go("/alerts");
    expect(assign.mock.calls).toEqual([["/alerts"]]);
    expect(second.blocked.value).toBeNull();
    // Once the path renders, the guard clears.
    window.name = "satlink:chunk-reload:/fine";
    await routerWith().go("/fine");
    expect(window.name).toBe("");
  });

  test("the shell says why at the threshold, with the reload button", async () => {
    window.matchMedia = (() => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    const { router, go } = routerWith();
    await go("/fine");
    const w = mount(App, { global: { plugins: [router] } });
    mounted.push(w);
    await go("/broken");
    expect(w.find(".held-note").exists()).toBe(false);
    for (const delay of [2_000, 5_000, 10_000]) await after(delay);
    const note = w.get(".held-note");
    expect(note.text()).toContain("The Satlink server could not be reached.");
    expect(note.text()).toContain("The page you chose opens when the server answers.");
    expect(note.find("button").text()).toBe("Reload page");
  });

  test("a path whose one load is spent says so in words, with a button that loads it afresh", async () => {
    window.matchMedia = (() => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    window.name = "satlink:chunk-reload:/broken";
    const { router, go, blocked } = routerWith();
    await go("/fine");
    const w = mount(App, { global: { plugins: [router] } });
    mounted.push(w);
    expect(w.find(".held-note").exists()).toBe(false);
    // The shell reads the version for the nav on its own.
    const before = probes();
    await go("/broken");
    const note = w.get(".held-note");
    expect(note.text()).toContain("could not be loaded");
    expect(note.text()).not.toContain("opens when the server answers");
    // No server question and no automatic load: only the reader's button tries again.
    expect(probes()).toBe(before);
    await after(60_000);
    expect(assign).not.toHaveBeenCalled();
    await note.get("button").trigger("click");
    expect(assign.mock.calls).toEqual([["/broken"]]);
    // Choosing a page that loads takes the note away.
    await go("/fine");
    expect(blocked.value).toBeNull();
    await flushPromises();
    expect(w.find(".held-note").exists()).toBe(false);
  });
});
