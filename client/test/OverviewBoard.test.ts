import { config, flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BannerSeverity, Banner, OverviewResponse, Reading } from "@satlink/shared";
import { POLL_INTERVAL_MS } from "../src/composables/usePolled";
import OverviewBoard from "../src/views/OverviewBoard.vue";
import boardSource from "../src/views/OverviewBoard.vue?raw";
import { syntheticOverview } from "../dev/seed";
import { toThreshold } from "./retries";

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

  const press = (w: Awaited<ReturnType<typeof board>>, env: string) =>
    w
      .findAll(".toggle button")
      .find((b) => b.text() === env)!
      .trigger("click");

  test("Dev draws the under-development notice and no readings", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, syntheticOverview("prod"))));
    const w = await board();
    expect(w.text()).not.toContain("under development");
    await press(w, "dev");
    await flushPromises();
    expect(w.text()).toContain("Dev is under development");
    expect(w.find("table").exists()).toBe(false);
    expect(w.find("section[aria-label='Estate status']").exists()).toBe(false);
    await press(w, "prod");
    expect(w.find("table").exists()).toBe(true);
    expect(w.text()).not.toContain("under development");
  });

  test("a payload missing a nested field is the unreadable state, not a half-drawn board", async () => {
    const bad = syntheticOverview("prod");
    delete (bad.services[0]!.prod as { status?: unknown }).status;
    fetchMock.mockResolvedValue(json(200, bad));
    const w = await board();
    await toThreshold();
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
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(live()).toBe("");
    await toThreshold();
    expect(live()).toContain("may be out of date");
    // A fresh Response per call: a body can be read once.
    fetchMock.mockImplementation(() => Promise.resolve(json(200, syntheticOverview("prod"))));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await flushPromises();
    expect(live()).toContain("Updates have resumed");
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(live()).toBe("");
  });

  test("the stale treatment never dims text", () => {
    expect(boardSource).not.toMatch(/opacity/);
  });

  test("Both shows the notice above prod, and only prod is ever requested", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(200, syntheticOverview("prod"))));
    const w = await board();
    for (const env of ["dev", "both", "prod", "both"]) {
      await press(w, env);
      await flushPromises();
    }
    expect(w.text()).toContain("Only prod is shown below.");
    expect(w.find("table").exists()).toBe(true);
    expect(w.findAll(".env-tag")).toHaveLength(0);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/overview?env=prod"]);
  });

  test("a 403 on Dev still says access is required", async () => {
    fetchMock.mockResolvedValue(json(403, {}));
    const w = await board();
    await press(w, "dev");
    expect(w.text()).toContain("Access required");
    expect(w.text()).not.toContain("under development");
  });

  test("draws four columns, with the coverage in the p95 header and in full once", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const heads = w.findAll("thead th").map((th) => th.text());
    expect(heads).toEqual(["Service", "Prod version", "p95 Traefik-routed only", "24 h"]);
    for (const row of w.findAll("tbody tr")) expect(row.findAll("td")).toHaveLength(3);
    expect(w.get(".footnote").text()).toContain("worst of the last 60 min");
    expect(w.get(".footnote").text()).toContain("LAN and tailnet hits are not counted");
  });

  const row = (w: Awaited<ReturnType<typeof board>>, name: string) =>
    w.findAll("tbody tr").find((r) => r.get("a").text() === name)!;

  test("every status has a glyph and words; only a fresh healthy one keeps them off screen", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    const seen = ["svc-alpha", "svc-bravo", "svc-charlie", "svc-echo", "svc-foxtrot"].map((n) => {
      const mark = row(w, n).get(".mark");
      const line = row(w, n).get(".status-line");
      return [n, mark.attributes("data-state"), mark.text(), line.classes().includes("sr-only")];
    });
    expect(seen).toEqual([
      ["svc-alpha", "healthy", "✓", true],
      ["svc-bravo", "unhealthy", "✕", false],
      ["svc-charlie", "unprobed", "?", false],
      ["svc-echo", "no_data", "", false],
      ["svc-foxtrot", "healthy", "✓", false],
    ]);
    const words = (n: string) => row(w, n).get(".status-line").text();
    expect(words("svc-alpha")).toContain("Healthy");
    expect(words("svc-bravo")).toContain("Unhealthy · http-503");
    expect(words("svc-charlie")).toContain("No health endpoint is registered.");
    expect(words("svc-echo")).toContain("Unavailable");
    expect(words("svc-echo")).toContain("No sample in the last 24 hours.");
    expect(words("svc-foxtrot")).toMatch(/Healthy.*stale, as of/);
    expect(row(w, "svc-charlie").get(".mark").classes()).toContain("tone-neutral");
    expect(row(w, "svc-echo").get(".mark").classes()).toContain("tone-neutral");
  });

  test("a stale or unavailable cell keeps its wording; dev ahead is a chip that says dev", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    expect(row(w, "svc-foxtrot").get(".version").text()).toContain("stale, as of");
    expect(row(w, "svc-foxtrot").get(".p95").text()).toContain("stale, as of");
    const gap = row(w, "svc-echo").get(".p95 .label");
    expect(gap.text()).toBe("Unavailable");
    expect(row(w, "svc-echo").get('.p95 [role="tooltip"]').text()).toContain(
      "No sample in the last 24 hours.",
    );
    expect(row(w, "svc-alpha").get(".ahead").text()).toBe("dev 2.5.0 is ahead");
    expect(row(w, "svc-delta").find(".dev .muted").exists()).toBe(false);
  });

  test("unprobed and not_wired are drawn as such, and a gap hour is never green", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = await board();
    expect(w.find("tr .chip[data-state='unprobed'].tone-neutral").exists()).toBe(true);
    expect(w.text()).toContain("Wired by SATL-9");
    const echo = w.findAll("tbody tr").find((r) => r.text().includes("svc-echo"))!;
    const states = echo.findAll(".cell").map((c) => c.attributes("data-state"));
    expect(states).toContain("no data");
    expect(states.filter((s) => s === "healthy")).toHaveLength(18);
  });

  test("the open-alerts tile: a count is a measurement, an unavailable evaluator is words", async () => {
    const seed = syntheticOverview("prod");
    const tileOf = (w: Awaited<ReturnType<typeof board>>) =>
      w.get("section[aria-label='Open alerts']");
    fetchMock.mockResolvedValue(json(200, seed));
    const some = await board();
    expect(tileOf(some).get("[data-open-alerts]").text()).toBe("1");
    expect(tileOf(some).text()).toContain("open");
    // The MTTA reading beside it stays not wired: there is no acknowledgement to measure.
    expect(tileOf(some).text()).toContain("Wired by SATL-9");

    // A measured zero is drawn as a zero: the evaluator is running and nothing is open.
    fetchMock.mockResolvedValue(
      json(200, {
        ...seed,
        kpis: {
          ...seed.kpis,
          openAlerts: {
            kind: "value",
            source: "alerts-evaluate",
            asOf: seed.generatedAt,
            stale: false,
            value: { open: 0 },
          },
        },
      }),
    );
    const none = await board();
    expect(tileOf(none).get("[data-open-alerts]").text()).toBe("0");

    // The evaluator is not running: no number at all.
    fetchMock.mockResolvedValue(
      json(200, {
        ...seed,
        kpis: {
          ...seed.kpis,
          openAlerts: {
            kind: "unavailable",
            source: "alerts-evaluate",
            reason: "collector_stale",
            asOf: seed.generatedAt,
            stale: true,
          },
        },
      }),
    );
    const stopped = await board();
    expect(tileOf(stopped).find("[data-open-alerts]").exists()).toBe(false);
    expect(tileOf(stopped).text()).toContain("Unavailable");
    expect(tileOf(stopped).text()).toContain("has not finished a run recently");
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

  test("shows the loading state, then the board with no updated time", async () => {
    fetchMock.mockResolvedValue(json(200, syntheticOverview("prod")));
    const w = mount(OverviewBoard);
    mounted.push(w);
    expect(w.text()).toContain("Loading the overview");
    await flushPromises();
    expect(w.find("table").exists()).toBe(true);
    expect(w.text()).not.toContain("updated ");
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
    await toThreshold();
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
    await toThreshold();
    expect(w.find("table").exists()).toBe(true);
    expect(w.get(".stale-note").text()).toContain("could not be reached");
    expect(w.get(".stale-note").text()).toContain("may be out of date");
    expect(w.find(".outdated").exists()).toBe(false);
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
        openAlerts: u("alerts-evaluate"),
        activeUsers: { argosy: u("active-users-argosy"), lyceum: u("active-users-lyceum") },
      },
      panels: {
        practiceCoverage: u("practices"),
        evals: u("pr-rounds"),
        llmUsage: u("llm-usage"),
      },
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
