// What each view draws about failing reads (invariant 16, docs/ui.md "Connection loss").
import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Component } from "vue";
import { syntheticEvals, syntheticOverview, syntheticPractices } from "../dev/seed";
import { syntheticService } from "../dev/seed-service";
import { syntheticDelivery } from "../dev/seed-delivery";
import { syntheticAlerts } from "../dev/seed-alerts";
import AlertsBoard from "../src/views/AlertsBoard.vue";
import ServicePracticesCard from "../src/components/service/ServicePracticesCard.vue";
import { POLL_INTERVAL_MS } from "../src/composables/usePolled";
import { PRACTICES_POLL_MS } from "../src/lib/practices";
import { createAppRouter } from "../src/router";
import { EVALS_POLL_MS } from "../src/lib/evals";
import EvalsBoard from "../src/views/EvalsBoard.vue";
import DeliveryBoard from "../src/views/DeliveryBoard.vue";
import OverviewBoard from "../src/views/OverviewBoard.vue";
import PracticesBoard from "../src/views/PracticesBoard.vue";
import ServiceBoard from "../src/views/ServiceBoard.vue";
import ServicesBoard from "../src/views/ServicesBoard.vue";
import BoxBoard from "../src/views/BoxBoard.vue";
import { syntheticBox } from "../dev/seed-box";
import boardNote from "../src/styles/base.css?raw";
import { toThreshold } from "./retries";

const sources = import.meta.glob("../src/{views,components}/**/*.vue", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
// happy-dom cannot build an opaque redirect; the browser test proves the real one.
const redirected = () => ({ type: "opaqueredirect", status: 0, ok: false }) as unknown as Response;
const down = () => Promise.reject(new TypeError("offline"));

const fetchMock = vi.fn();
const reload = vi.fn();
const mounted: Array<{ unmount(): void }> = [];

interface View {
  name: string;
  component: Component;
  path: string;
  props?: Record<string, unknown>;
  interval: number;
  good: () => Response;
  loading: string;
  noData: string | null;
  /** Something only the data draws. */
  figure: string;
}

const VIEWS: View[] = [
  {
    name: "Overview",
    component: OverviewBoard,
    path: "/",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticOverview("prod")),
    loading: "Loading the overview",
    noData: "No overview to show",
    figure: "svc-alpha",
  },
  {
    name: "Services",
    component: ServicesBoard,
    path: "/services",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticOverview("prod")),
    loading: "Loading the services",
    noData: "No services to show",
    figure: "svc-alpha",
  },
  {
    name: "Service",
    component: ServiceBoard,
    path: "/services/svc-alpha",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticService("svc-alpha", "prod", new Date())),
    loading: "Loading the service",
    noData: "No service to show",
    figure: "2.4.1",
  },
  {
    name: "Practices",
    component: PracticesBoard,
    path: "/practices",
    interval: PRACTICES_POLL_MS,
    good: () => json(200, syntheticPractices("ok")),
    loading: "Loading the practices",
    noData: "No practices to show",
    figure: "repo-alpha",
  },
  {
    name: "Evals",
    component: EvalsBoard,
    path: "/evals",
    interval: EVALS_POLL_MS,
    good: () => json(200, syntheticEvals("value")),
    loading: "Loading the evals",
    noData: "No evals to show",
    figure: "Pull requests reviewed",
  },
  {
    name: "Delivery",
    component: DeliveryBoard,
    path: "/delivery",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticDelivery("value")),
    loading: "Loading the delivery ledger",
    noData: "No delivery to show",
    figure: "svc-alpha",
  },
  {
    name: "Alerts",
    component: AlertsBoard,
    path: "/alerts",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticAlerts("configured")),
    loading: "Loading the alerts",
    noData: "No alerts to show",
    figure: "svc-bravo",
  },
  {
    name: "the practices card",
    component: ServicePracticesCard,
    path: "/",
    props: { service: "svc-alpha" },
    interval: PRACTICES_POLL_MS,
    good: () => json(200, syntheticPractices("ok")),
    loading: "Loading the practices",
    noData: null,
    figure: "repo-foxtrot",
  },
  {
    name: "Box",
    component: BoxBoard,
    path: "/box",
    interval: POLL_INTERVAL_MS,
    good: () => json(200, syntheticBox("7d")),
    loading: "Loading the box",
    noData: "Nothing to show",
    figure: "svc-alpha",
  },
];

// The Service board holds the practices card, which reads for itself: here it never answers, so
// only the board's own reads are on trial.
let answer: () => Response | Promise<Response>;
function serve(view: View, next: () => Response | Promise<Response>) {
  answer = next;
  fetchMock.mockImplementation((url: string) =>
    view.name === "Service" && url === "/api/practices"
      ? new Promise(() => undefined)
      : Promise.resolve().then(() => answer()),
  );
}

async function draw(view: View) {
  const router = createAppRouter(createMemoryHistory());
  await router.push(view.path);
  await router.isReady();
  const w = mount(view.component, {
    props: view.props,
    global: { plugins: [router], stubs: { RouterLink: RouterLinkStub } },
  });
  mounted.push(w);
  await flushPromises();
  return w;
}

async function after(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 10, 12, 0, 0));
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  reload.mockReset();
});

test("no view keeps the dashed outline", () => {
  expect(Object.keys(sources).length).toBeGreaterThan(20);
  for (const [file, source] of Object.entries(sources)) {
    expect(source, file).not.toMatch(/outdated|outline: 2px dashed/);
  }
  expect(boardNote).not.toMatch(/outline: 2px dashed/);
});

describe.each(VIEWS)("$name", (view) => {
  const note = (w: Awaited<ReturnType<typeof draw>>) => w.find(".connection");

  test("is quiet for three failures, then says so with the time of the data and a button", async () => {
    serve(view, view.good);
    const w = await draw(view);
    const before = w.text();
    serve(view, down);
    await after(view.interval);
    await after(2_000);
    await after(5_000);
    expect(note(w).exists()).toBe(false);
    expect(w.text()).toBe(before);
    await after(10_000);
    expect(note(w).text()).toContain("could not be reached");
    expect(note(w).text()).toMatch(
      /Showing the last good data from 12:00:00: it may be out of date\./,
    );
    expect(w.text()).toContain(view.figure);
    expect(w.find(".outdated").exists()).toBe(false);
    await note(w).get("button").trigger("click");
    expect(reload).toHaveBeenCalledTimes(1);
    serve(view, view.good);
    await after(30_000);
    expect(note(w).exists()).toBe(false);
  });

  test("dates old data that is not from today", async () => {
    vi.setSystemTime(new Date(2026, 10, 10, 23, 59, 0));
    serve(view, view.good);
    const w = await draw(view);
    serve(view, down);
    await after(view.interval);
    await toThreshold();
    // Still flagged past midnight: the time gains its date at a later read.
    vi.setSystemTime(new Date(2026, 10, 11, 0, 20, 0));
    await after(30_000);
    expect(note(w).text()).toContain("from 10 Nov 23:59:00");
  });

  test("with no data, loads quietly until the threshold, then shows words and no figure", async () => {
    serve(view, down);
    const w = await draw(view);
    await after(2_000);
    await after(5_000);
    expect(w.text()).toContain(view.loading);
    expect(w.find("button.reload").exists()).toBe(false);
    if (view.noData !== null) expect(w.find("[aria-busy='true']").exists()).toBe(true);
    await after(10_000);
    expect(w.text()).not.toContain(view.loading);
    if (view.noData !== null) {
      expect(w.text()).toContain(view.noData);
      expect(w.text()).toContain("Retrying every 30 s.");
    }
    expect(w.text()).toContain("could not be reached");
    expect(w.text()).toMatch(/Nothing is shown/);
    expect(w.text()).not.toContain(view.figure);
    expect(w.find("button.reload").exists()).toBe(true);
  });

  test("a 403 takes the data at once and stays through later failures", async () => {
    serve(view, view.good);
    const w = await draw(view);
    serve(view, () => json(403));
    await after(view.interval);
    for (const next of [down, () => json(503), redirected, redirected]) {
      expect(w.text()).toContain("Access required");
      expect(w.text()).not.toContain(view.figure);
      expect(note(w).exists()).toBe(false);
      serve(view, next);
      await after(30_000);
    }
    expect(w.text()).toContain("Access required");
    expect(reload).not.toHaveBeenCalled();
    serve(view, view.good);
    // The last two answers were redirects, so the next read is a poll interval away.
    await after(view.interval);
    expect(w.text()).toContain(view.figure);
  });

  test("a confirmed lapse says so over the kept data, and a network failure leaves it", async () => {
    serve(view, view.good);
    const w = await draw(view);
    serve(view, redirected);
    await after(view.interval);
    expect(note(w).exists()).toBe(false);
    await after(2_000);
    expect(note(w).text()).toContain("Your sign-in appears to have ended.");
    expect(note(w).text()).toContain("from 12:00:00");
    expect(note(w).find("button").text()).toBe("Reload page");
    expect(w.text()).toContain(view.figure);
    expect(reload).toHaveBeenCalledTimes(1);
    serve(view, down);
    await after(view.interval);
    await toThreshold();
    expect(note(w).text()).toContain("sign-in appears to have ended");
    serve(view, view.good);
    await after(30_000);
    expect(note(w).exists()).toBe(false);
  });

  test("a lapse with no data is the words and the button alone", async () => {
    serve(view, redirected);
    const w = await draw(view);
    await after(2_000);
    expect(note(w).text()).toContain("sign-in appears to have ended");
    expect(note(w).text()).not.toContain("last good data");
    expect(w.text()).not.toContain(view.loading);
    if (view.noData !== null) expect(w.text()).not.toContain(view.noData);
    expect(w.findAll("button.reload")).toHaveLength(1);
  });

  test("signin, network, signin is not a confirmed lapse", async () => {
    serve(view, view.good);
    const w = await draw(view);
    serve(view, redirected);
    await after(view.interval);
    serve(view, down);
    await after(2_000);
    serve(view, redirected);
    await after(2_000);
    expect(note(w).exists()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  test("old data is flagged by the first failure, a first redirect included", async () => {
    serve(view, view.good);
    const w = await draw(view);
    serve(view, redirected);
    vi.setSystemTime(Date.now() + 3_600_000);
    await after(view.interval);
    expect(note(w).text()).toContain("The latest read did not succeed.");
    expect(note(w).text()).toContain("may be out of date");
    expect(w.text()).not.toContain("sign-in");
  });

  test("config is said on the first read", async () => {
    vi.stubEnv("VITE_API_BASE", "http://api.example.test/api");
    serve(view, view.good);
    const w = await draw(view);
    expect(w.text()).toContain("not allowed");
    vi.unstubAllEnvs();
  });
});

describe("the Overview and Service boards", () => {
  test.each(VIEWS.filter((v) => v.name === "Overview" || v.name === "Service"))(
    "$name: Dev shows a lapsed sign-in too, and no reading",
    async (view) => {
      serve(view, view.good);
      const w = await draw(view);
      await w
        .findAll(".toggle button")
        .find((b) => b.text().toLowerCase() === "dev")!
        .trigger("click");
      await flushPromises();
      expect(w.text()).toContain("Dev is under development");
      serve(view, redirected);
      await after(view.interval);
      await after(2_000);
      expect(w.get(".connection").text()).toContain("sign-in appears to have ended");
      expect(w.get(".connection").text()).not.toContain("last good data");
    },
  );

  test("an unknown service is said on the first answer, and ranks below a refusal", async () => {
    const view = VIEWS.find((v) => v.name === "Service")!;
    serve(view, () => json(404));
    const w = await draw(view);
    expect(w.text()).toContain("Unknown service");
    serve(view, () => json(403));
    await after(2_000);
    expect(w.text()).toContain("Access required");
    expect(w.text()).not.toContain("Unknown service");
    serve(view, () => json(404));
    await after(30_000);
    expect(w.text()).toContain("Access required");
  });

  test("a render that threw is said at once", async () => {
    const view = VIEWS[0]!;
    serve(view, view.good);
    const w = mount(OverviewBoard, {
      global: {
        stubs: {
          RouterLink: RouterLinkStub,
          BoxCard: {
            setup() {
              throw new Error("boom");
            },
            template: "<i />",
          },
        },
      },
    });
    mounted.push(w);
    await flushPromises();
    expect(w.text()).toContain("No overview to show");
    expect(w.text()).toContain("cannot read");
  });
});

test("the card's failure changes nothing outside the card", async () => {
  const service = VIEWS.find((v) => v.name === "Service")!;
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(url === "/api/practices" ? json(503) : service.good()),
  );
  const w = await draw(service);
  await toThreshold();
  expect(w.findAll(".connection")).toHaveLength(1);
  expect(w.get(".card.practices .connection").text()).toContain("reported an error");
  expect(w.text()).toContain("2.4.1");
});
