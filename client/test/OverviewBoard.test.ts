import { config, flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  BannerSeverity,
  Banner,
  OverviewEnv,
  OverviewResponse,
  Reading,
} from "@satlink/shared";
import { POLL_INTERVAL_MS } from "../src/composables/usePolled";
import OverviewBoard from "../src/views/OverviewBoard.vue";
import boardSource from "../src/views/OverviewBoard.vue?raw";
import { syntheticOverview } from "../dev/seed";

// The services table links to the Service board; these tests mount the board without a router.
config.global.stubs = { RouterLink: RouterLinkStub };

const fetchMock = vi.fn();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

// Every mounted board polls and listens on the document, so each test unmounts its own.
const mounted: Array<{ unmount(): void }> = [];

async function board() {
  const w = mount(OverviewBoard);
  mounted.push(w);
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function bannerOf(severity: BannerSeverity): Reading<Banner> {
  const counts = {
    healthy: 1,
    unhealthy: severity === "degraded" ? 1 : 0,
    unreachable: severity === "down" ? 1 : 0,
    unprobed: 0,
    noData: 0,
    probed: 1,
    stale: 0,
  };
  const worst =
    severity === "down"
      ? ({ service: "svc-x", env: "prod", state: "unreachable" } as const)
      : severity === "degraded"
        ? ({ service: "svc-x", env: "prod", state: "unhealthy" } as const)
        : undefined;
  return {
    kind: "value",
    source: "probe",
    asOf: "2026-11-10T12:00:00.000Z",
    stale: false,
    value: { severity, counts, text: `banner text ${severity}`, ...(worst ? { worst } : {}) },
  };
}

describe("OverviewBoard", () => {
  for (const severity of ["ok", "degraded", "down", "unknown"] as const) {
    test(`the banner follows the API's severity: ${severity}`, async () => {
      fetchMock.mockResolvedValue(
        json(200, { ...syntheticOverview("prod"), banner: bannerOf(severity) }),
      );
      const w = await board();
      const banner = w.get("section[aria-label='Estate status']");
      expect(banner.attributes("data-severity")).toBe(severity);
      expect(banner.text()).toContain(`banner text ${severity}`);
      expect(banner.classes()).toContain(
        { ok: "tone-ok", degraded: "tone-warn", down: "tone-bad", unknown: "tone-neutral" }[
          severity
        ],
      );
    });
  }

  const counts = (over: Partial<Banner["counts"]>) => ({
    healthy: 5,
    unhealthy: 0,
    unreachable: 0,
    unprobed: 0,
    noData: 0,
    probed: 5,
    stale: 0,
    ...over,
  });
  const banner = (
    severity: BannerSeverity,
    text: string,
    over: Partial<Banner["counts"]>,
    worst?: Banner["worst"],
  ): Reading<Banner> => ({
    kind: "value",
    source: "probe",
    asOf: "2026-11-10T12:00:00.000Z",
    stale: false,
    value: { severity, counts: counts(over), text, ...(worst ? { worst } : {}) },
  });

  test("an ok severity that the counts contradict is not drawn green or healthy", async () => {
    const lying = banner("ok", "5 of 8 probed healthy", { unhealthy: 2, unreachable: 1, stale: 3 });
    fetchMock.mockResolvedValue(json(200, { ...syntheticOverview("prod"), banner: lying }));
    const w = await board();
    const el = w.get("section[aria-label='Estate status']");
    expect(el.attributes("data-severity")).toBe("inconsistent");
    expect(el.classes()).toContain("tone-neutral");
    expect(el.classes()).not.toContain("tone-ok");
    expect(el.text()).toContain("Inconsistent banner");
    expect(el.text()).not.toContain("All probed services are healthy");
  });

  test("a degraded banner without a worst service says what the API said, not unknown", async () => {
    const b = banner("degraded", "4 of 5 probed healthy", { unhealthy: 1 });
    fetchMock.mockResolvedValue(json(200, { ...syntheticOverview("prod"), banner: b }));
    const el = (await board()).get("section[aria-label='Estate status']");
    expect(el.attributes("data-severity")).toBe("degraded");
    expect(el.text()).toContain("4 of 5 probed healthy");
    expect(el.text()).not.toMatch(/unknown/i);
  });

  test("a healthy ok banner is green and headlines the API's own text", async () => {
    const b = banner("ok", "5 of 5 probed healthy", {});
    fetchMock.mockResolvedValue(json(200, { ...syntheticOverview("prod"), banner: b }));
    const el = (await board()).get("section[aria-label='Estate status']");
    expect(el.classes()).toContain("tone-ok");
    expect(el.text()).toContain("5 of 5 probed healthy");
  });

  test("a Dev answer that arrives after Prod was chosen is dropped", async () => {
    const pending: Record<string, (r: Response) => void> = {};
    fetchMock.mockImplementation((url: string) => {
      const env = new URL(url, "http://x").searchParams.get("env")!;
      return new Promise((resolve) => (pending[env] = resolve));
    });
    const w = mount(OverviewBoard);
    mounted.push(w);
    pending.prod!(json(200, syntheticOverview("prod")));
    await flushPromises();
    const buttons = () => w.findAll(".toggle button");
    await buttons()
      .find((b) => b.text() === "dev")!
      .trigger("click");
    await buttons()
      .find((b) => b.text() === "prod")!
      .trigger("click");
    pending.prod!(json(200, syntheticOverview("prod")));
    await flushPromises();
    pending.dev!(json(200, syntheticOverview("dev")));
    await flushPromises();
    expect(w.find("table").exists()).toBe(true);
    expect(w.findAll(".env-tag")).toHaveLength(0);
    expect(w.find(".toggle button.active").text()).toBe("prod");
  });

  test("a Dev request that never answers does not hold Prod on loading", async () => {
    fetchMock.mockImplementation((url: string) => {
      const env = new URL(url, "http://x").searchParams.get("env");
      if (env === "dev") return new Promise(() => {});
      return Promise.resolve(json(200, syntheticOverview("prod")));
    });
    const w = await board();
    await w
      .findAll(".toggle button")
      .find((b) => b.text() === "dev")!
      .trigger("click");
    await flushPromises();
    expect(w.text()).toContain("Loading the overview");
    await w
      .findAll(".toggle button")
      .find((b) => b.text() === "prod")!
      .trigger("click");
    await flushPromises();
    expect(w.find("table").exists()).toBe(true);
    expect(w.text()).not.toContain("Loading the overview");
  });

  test("a payload missing a nested field is the unreadable state, not a half-drawn board", async () => {
    const bad = syntheticOverview("prod");
    delete (bad.services[0]!.prod as { status?: unknown }).status;
    fetchMock.mockResolvedValue(json(200, bad));
    const w = await board();
    expect(w.find("table").exists()).toBe(false);
    expect(w.text()).toContain("cannot read");
  });

  test("a disallowed API base shows the config state and sends nothing", async () => {
    vi.stubEnv("VITE_API_BASE", "http://api.example.test/api");
    const w = await board();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(w.text()).toContain("not allowed");
    vi.unstubAllEnvs();
  });

  test("recovery after a failed refresh is announced once in the polite live region", async () => {
    fetchMock.mockResolvedValueOnce(json(200, syntheticOverview("prod")));
    const w = await board();
    const live = () => w.get("[role='status']").text();
    expect(live()).toBe("");
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(live()).toContain("may be out of date");
    // A fresh Response per call: a body can be read once.
    fetchMock.mockImplementation(() => Promise.resolve(json(200, syntheticOverview("prod"))));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(live()).toContain("Updates have resumed");
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(live()).toBe("");
  });

  test("restarts and uptime that are unavailable for one reason are said once", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const echo = w.findAll("tbody tr").find((r) => r.text().includes("svc-echo"))!;
    expect(echo.findAll("td")[4]!.findAll(".reading")).toHaveLength(1);
  });

  test("the stale treatment never dims text", () => {
    expect(boardSource).not.toMatch(/opacity/);
  });

  test("the Prod / Dev / Both toggle calls the API with that env", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        json(
          200,
          syntheticOverview(new URL(url, "http://x").searchParams.get("env") as OverviewEnv),
        ),
      ),
    );
    const w = await board();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/overview?env=prod");
    for (const env of ["dev", "both", "prod"]) {
      await w
        .findAll(".toggle button")
        .find((b) => b.text() === env)!
        .trigger("click");
      await flushPromises();
      expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(`/api/overview?env=${env}`);
    }
    // Both shows each environment's face of a service on its own line.
    await w
      .findAll(".toggle button")
      .find((b) => b.text() === "both")!
      .trigger("click");
    await flushPromises();
    expect(w.findAll(".env-tag").map((t) => t.text())).toContain("dev");
  });

  test("shows the coverage label on every p95 and request-rate cell, and the full text once", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const rows = w.findAll("tbody tr");
    for (const row of rows) {
      const cells = row.findAll("td");
      expect(cells[2]!.text()).toContain("Traefik-routed only");
      expect(cells[3]!.text()).toContain("Traefik-routed only");
    }
    expect(w.get(".footnote").text()).toContain("LAN and tailnet hits are not counted");
  });

  test("unprobed and not_wired are drawn as such, and a gap hour is never green", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    expect(w.find("tr [data-state='unprobed'].tone-neutral").exists()).toBe(true);
    expect(w.text()).toContain("Wired by SATL-37");
    const echo = w.findAll("tbody tr").find((r) => r.text().includes("svc-echo"))!;
    const states = echo.findAll(".cell").map((c) => c.attributes("data-state"));
    expect(states).toContain("no data");
    expect(states.filter((s) => s === "healthy")).toHaveLength(18);
  });

  test("container memory: usage with a limit, no-limit named as such, never a made-up limit", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const rows = w.findAll(".containers li").map((li) => li.text());
    expect(rows).toHaveLength(4);
    expect(rows[1]).toContain("no limit");
    expect(rows[0]).toContain("/");
    expect(rows[1]).not.toContain("/");
  });

  test("container memory: a very long name truncates in place, full name on hover, usage stays whole", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const row = w.findAll(".containers li")[3]!;
    const name = row.find(".name");
    expect(name.text()).toMatch(/^[0-9a-f]{64}-/);
    expect(name.attributes("title")).toBe(name.text());
    expect(row.find(".usage").text()).toBe("0.1 GB (no limit)");
    expect(row.findAll(".mono")).toHaveLength(2);
  });

  test("shows the loading state, then 'updated <time>'", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = mount(OverviewBoard);
    mounted.push(w);
    expect(w.text()).toContain("Loading the overview");
    await flushPromises();
    expect(w.get(".updated").text()).toMatch(/^updated \d\d:\d\d:\d\d$/);
  });

  test("each service name links to its Service board, by an encoded route param", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const links = w.findAllComponents(RouterLinkStub);
    expect(links.map((l) => l.text())).toContain("svc-alpha");
    expect(links.find((l) => l.text() === "svc-alpha")?.props("to")).toEqual({
      name: "service",
      params: { name: "svc-alpha" },
    });
  });

  test("an empty estate says so", async () => {
    fetchMock.mockResolvedValue(json(200, { ...syntheticOverview("prod"), services: [] }));
    expect((await board()).text()).toContain("No services are registered yet.");
  });

  test("with no data, a server error is words, not a blank or a raw error", async () => {
    fetchMock.mockResolvedValue(json(503, { error: "overview unavailable" }));
    const w = await board();
    expect(w.get("[role='alert']").text()).toContain("The Satlink server reported an error.");
    expect(w.find("table").exists()).toBe(false);
  });

  test("a 403 shows the Access required state and Try again reads the API again", async () => {
    fetchMock.mockResolvedValueOnce(json(403, { error: "forbidden" }));
    const w = await board();
    expect(w.text()).toContain("Access required");
    expect(w.find("input").exists()).toBe(false);
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    await w
      .findAll("button")
      .find((b) => b.text() === "Try again")!
      .trigger("click");
    await flushPromises();
    expect(fetchMock.mock.calls.at(-1)?.[1].headers.Authorization).toBeUndefined();
    expect(w.find("table").exists()).toBe(true);
  });

  test("polls every 30 s, pauses while hidden and refreshes on return", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    await board();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    hidden.mockRestore();
  });

  test("a failed refresh keeps the last good data, visibly marked out of date", async () => {
    fetchMock.mockResolvedValueOnce(json(200, syntheticOverview("prod")));
    const w = await board();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await flushPromises();
    expect(w.find("table").exists()).toBe(true);
    expect(w.get(".stale-note").text()).toContain("could not be reached");
    expect(w.get(".stale-note").text()).toContain("may be out of date");
    expect(w.get(".data").classes()).toContain("outdated");
  });
});

// A measurement may be 0; the absence of one never is. With every collector failing, no cell
// of the board may carry a bare 0 for a reading.
describe("an all-unavailable overview", () => {
  function allUnavailable(): OverviewResponse {
    const u = (source: string) =>
      ({
        kind: "unavailable",
        source,
        reason: "collector_unavailable",
        asOf: null,
        stale: false,
      }) as const;
    const seed = syntheticOverview("prod");
    return {
      ...seed,
      banner: u("probe"),
      kpis: {
        ...seed.kpis,
        servicesHealthy: u("probe"),
        devAhead: u("ledger"),
        activeUsers: { argosy: u("active-users-argosy"), lyceum: u("active-users-lyceum") },
      },
      panels: { ...seed.panels, practiceCoverage: u("practices") },
      services: seed.services.map((s) => ({
        ...s,
        devChip: u("ledger"),
        ...Object.fromEntries(
          (["prod", "dev"] as const)
            .filter((e) => s[e] !== undefined)
            .map((e) => [
              e,
              {
                ...s[e]!,
                status: u("probe"),
                identity: u("probe"),
                restarts: u("docker"),
                startedAt: u("docker"),
                p95: u("traefik"),
                requestRate: u("traefik"),
                series24h: s[e]!.series24h.map((c) => ({
                  hour: c.hour,
                  kind: "unavailable" as const,
                  reason: "no_samples" as const,
                })),
              },
            ]),
        ),
      })),
      box: {
        disks: seed.box.disks.map((d) => ({ mount: d.mount, reading: u("disk") })),
        memory: u("memory"),
        gpu: u("gpu"),
        backup: u("backup"),
        containerMemory: u("container-memory"),
      },
    };
  }

  test("no text node is a bare number, and no cell is green", async () => {
    fetchMock.mockResolvedValue(json(200, allUnavailable()));
    const w = await board();
    expect(w.find("table").exists()).toBe(true);
    const walker = document.createTreeWalker(w.element, NodeFilter.SHOW_TEXT);
    const bare: string[] = [];
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const t = (n.textContent ?? "").trim();
      if (/^[-+]?\d+([.,]\d+)?%?$/.test(t)) bare.push(t);
    }
    expect(bare).toEqual([]);
    expect(w.text()).not.toMatch(/\b0\s*(ms|\/ min|restarts|GB|TB|%)/);
    expect(w.findAll(".cell[data-state='healthy']")).toHaveLength(0);
    expect(w.findAll("[data-state='healthy'], .tone-ok")).toHaveLength(0);
  });
});
