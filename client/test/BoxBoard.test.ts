import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { createMemoryHistory } from "vue-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BoxResponse } from "@satlink/shared";
import { syntheticBox } from "../dev/seed-box";
import { isBox } from "../src/api/box-shape";
import {
  bucketText,
  changeText,
  formatChange,
  growthText,
  seriesValues,
  sortContainers,
} from "../src/lib/box-page";
import { createAppRouter } from "../src/router";
import BoxBoard from "../src/views/BoxBoard.vue";

const NOW = new Date("2026-06-01T12:30:00Z");
const fetchMock = vi.fn();
const mounted: Array<{ unmount(): void }> = [];

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

async function show(body: BoxResponse, path = "/box") {
  fetchMock.mockImplementation(() => Promise.resolve(json(body)));
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  const wrapper = mount(BoxBoard, {
    global: { plugins: [router], stubs: { RouterLink: RouterLinkStub } },
  });
  mounted.push(wrapper);
  await flushPromises();
  return { wrapper, router };
}

const tile = (wrapper: Awaited<ReturnType<typeof show>>["wrapper"], name: string) =>
  wrapper.get(`section[aria-label="${name}"]`);

describe("The box board", () => {
  test("asks for 7 d, or the range in the URL", async () => {
    await show(syntheticBox("7d", "default", NOW));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/box?range=7d");
    fetchMock.mockClear();
    await show(syntheticBox("30d", "default", NOW), "/box?range=30d");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/box?range=30d");
  });

  test("the range toggle reads the other range and keeps it in the URL", async () => {
    const { wrapper, router } = await show(syntheticBox("7d", "default", NOW));
    fetchMock.mockImplementation(() => Promise.resolve(json(syntheticBox("24h", "default", NOW))));
    await wrapper.get('[aria-label="Time range"] button').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.range).toBe("24h");
    expect(wrapper.text()).toContain("24 h ago");
  });

  test("a failed collector says so in its tile and chart, with no number", async () => {
    const { wrapper } = await show(syntheticBox("7d", "degraded", NOW));
    const cpu = tile(wrapper, "CPU");
    expect(cpu.text()).toContain("Unavailable");
    expect(cpu.find(".big").exists()).toBe(false);
    const chart = wrapper.get('[data-chart="cpu"]');
    expect(chart.text()).toContain("could not read its source");
    expect(chart.find("svg").exists()).toBe(false);
  });

  test("a measured 0 is drawn as 0", async () => {
    const body = syntheticBox("7d", "default", NOW);
    if (body.now.cpuPercent.kind !== "value") throw new Error("seed");
    body.now.cpuPercent.value = 0;
    const { wrapper } = await show(body);
    expect(tile(wrapper, "CPU").get(".big").text()).toBe("0");
  });

  test("what nothing collects is not wired and names its ticket", async () => {
    const { wrapper } = await show(syntheticBox("7d", "default", NOW));
    const blocks = wrapper.findAll('[data-kind="not_wired"].block');
    expect(blocks.map((b) => b.attributes("aria-label"))).toEqual([
      "What is using the space",
      "Network up and down",
      "Disk I/O",
    ]);
    for (const b of blocks) expect(b.text()).toContain("SATL-176");
  });

  test("six containers, then all of them", async () => {
    const { wrapper } = await show(syntheticBox("7d", "default", NOW));
    const rows = () => wrapper.findAll(".containers tbody tr");
    expect(rows()).toHaveLength(6);
    const more = wrapper.get(".containers button.more");
    expect(more.text()).toBe("Show all 9 containers");
    await more.trigger("click");
    expect(rows()).toHaveLength(9);
    expect(more.attributes("aria-expanded")).toBe("true");
  });

  test("containers can be searched, across all of them", async () => {
    const body = syntheticBox("7d", "default", NOW);
    if (body.containers.kind !== "value") throw new Error("seed");
    const rows = body.containers.value.rows;
    const smallest = sortContainers(rows, "used", "asc")[0]!.name;
    const { wrapper } = await show(body);
    const search = wrapper.get('.containers input[type="search"]');
    await search.setValue(`  ${smallest.toUpperCase()} `);
    expect(wrapper.findAll(".containers tbody tr th").map((th) => th.text())).toContain(smallest);
    expect(wrapper.find(".containers button.more").exists()).toBe(false);
    await search.setValue("nothing-is-called-this");
    expect(wrapper.find(".containers table").exists()).toBe(false);
    expect(wrapper.get(".containers").text()).toContain("No container matches");
  });

  test("a column header orders the containers, and a second click reverses it", async () => {
    const { wrapper } = await show(syntheticBox("7d", "default", NOW));
    const names = () => wrapper.findAll(".containers tbody tr th").map((th) => th.text());
    const header = () => wrapper.findAll(".containers thead th")[0]!;
    await header().get("button").trigger("click");
    expect(header().attributes("aria-sort")).toBe("ascending");
    const up = names();
    expect(up).toEqual([...up].sort((a, b) => a.localeCompare(b)));
    await header().get("button").trigger("click");
    expect(header().attributes("aria-sort")).toBe("descending");
    expect(names()[0]!.localeCompare(up[0]!)).toBeGreaterThan(0);
  });

  test("each chart heads with now and peak, and reads the point under the pointer", async () => {
    const { wrapper } = await show(syntheticBox("7d", "default", NOW));
    for (const name of ["cpu", "memory", "gpu", "temps"]) {
      expect(wrapper.get(`[data-chart="${name}"] .stat`).text()).toMatch(/^now .+ \| peak .+$/);
    }
    const plot = wrapper.get('[data-chart="cpu"] .plot');
    expect(plot.find(".readout").exists()).toBe(false);
    await plot.trigger("keydown", { key: "ArrowLeft" });
    expect(plot.get(".readout").text()).toMatch(/%|no sample/);
    expect(wrapper.get('[data-chart="cpu"] time').text()).toMatch(/\d{2}:\d{2}$/);
    await plot.trigger("pointerleave");
    expect(plot.find(".readout").exists()).toBe(false);
  });

  test("a stale sensor says so, and an unread group is a line under the table", async () => {
    const body = syntheticBox("7d", "degraded", NOW);
    body.sensors.gpu = {
      kind: "unavailable",
      source: "host-gpu",
      reason: "collector_error",
      asOf: null,
      stale: false,
    };
    const { wrapper } = await show(body);
    const card = wrapper.get(".sensors");
    expect(card.text()).toContain("stale, as of");
    expect(card.text()).toContain("GPU sensors:");
    expect(tile(wrapper, "Hottest sensor").text()).toContain("GPU sensors not read");
  });

  test("a chart shades the time with no history and says since when", async () => {
    const { wrapper } = await show(syntheticBox("30d", "default", NOW), "/box?range=30d");
    const cpu = wrapper.get('[data-chart="cpu"]');
    expect(cpu.find("rect.empty").exists()).toBe(true);
    expect(cpu.text()).toContain("Collected since");
  });

  test("a gap breaks the line, and history that fills the range is not shaded", async () => {
    const { wrapper } = await show(syntheticBox("7d", "default", NOW));
    const cpu = wrapper.get('[data-chart="cpu"]');
    expect(cpu.find("rect.empty").exists()).toBe(false);
    expect(cpu.findAll("polyline")).toHaveLength(2);
  });

  test("a body for another range, or with a broken point, is refused", () => {
    const body = syntheticBox("7d", "default", NOW);
    expect(isBox(body, "7d")).toBe(true);
    expect(isBox(body, "24h")).toBe(false);
    const broken = JSON.parse(JSON.stringify(body)) as { charts: { cpu: { value: unknown } } };
    broken.charts.cpu.value = { points: [{ kind: "value", at: "x" }], since: null };
    expect(isBox(broken, "7d")).toBe(false);
  });
});

describe("box page words", () => {
  test("a gap is null, never 0", () => {
    expect(
      seriesValues([
        { at: "a", kind: "value", mean: 0, max: 0 },
        { at: "b", kind: "unavailable", reason: "no_samples" },
      ]),
    ).toEqual([0, null]);
  });

  test("a pointed gap says so, and before the first sample is not a gap", () => {
    const gap = { at: "2026-06-01T00:00:00Z", kind: "unavailable", reason: "no_samples" } as const;
    const fmt = (v: number) => String(v);
    expect(bucketText(gap, null, "7d", fmt)).toBe("no sample");
    expect(bucketText(gap, "2026-06-02T00:00:00Z", "7d", fmt)).toBe("no history yet");
    expect(bucketText({ at: gap.at, kind: "value", mean: 0, max: 0 }, null, "7d", fmt)).toBe("0");
    expect(bucketText({ at: gap.at, kind: "value", mean: 1, max: 4 }, null, "7d", fmt)).toBe(
      "avg 1 · max 4",
    );
  });

  test("a container with no limit or no history sorts last both ways, never as 0", () => {
    const row = (name: string, limitBytes: number | null, change: number | null) => ({
      name,
      usedBytes: 1,
      limitBytes,
      change7d:
        change === null
          ? ({ kind: "unavailable", reason: "no_samples" } as const)
          : ({ kind: "value", bytes: change } as const),
      trend: [],
    });
    const rows = [row("a", null, null), row("b", 5, -2), row("c", 9, 3)];
    const order = (key: "limit" | "change", dir: "asc" | "desc") =>
      sortContainers(rows, key, dir).map((r) => r.name);
    expect(order("limit", "asc")).toEqual(["b", "c", "a"]);
    expect(order("limit", "desc")).toEqual(["c", "b", "a"]);
    expect(order("change", "asc")).toEqual(["b", "c", "a"]);
    expect(order("change", "desc")).toEqual(["c", "b", "a"]);
  });

  test("changes and growth", () => {
    expect(formatChange(10)).toBe("0");
    expect(formatChange(1.5 * 1024 ** 3)).toBe("+1.5 GB");
    expect(formatChange(-(1024 ** 3))).toBe("−1.0 GB");
    expect(changeText({ kind: "unavailable", reason: "no_samples" })).toBe("no history");
    const from = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
    const grown = (days: number) =>
      growthText({ kind: "value", bytes: 1024 ** 3, from: from(days) }, NOW.toISOString());
    expect(grown(30)).toBe("+1.0 GB in 30 d");
    expect(grown(12)).toContain("+1.0 GB in 12 d, history starts");
    expect(growthText({ kind: "unavailable", reason: "no_samples" }, NOW.toISOString())).toContain(
      "No growth figure yet",
    );
  });
});
