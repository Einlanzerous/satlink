import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PracticesResponse } from "@satlink/shared";
import { syntheticPractices } from "../dev/seed";
import { isPractices } from "../src/api/practices-shape";
import ServicePracticesCard from "../src/components/service/ServicePracticesCard.vue";
import { PRACTICES_POLL_MS, rowForService, type PracticesOk } from "../src/lib/practices";
import { toThreshold } from "./retries";

const NOW = new Date("2026-11-10T12:30:00.000Z");
const fetchMock = vi.fn();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const mounted: Array<{ unmount(): void }> = [];

const scan = (): PracticesOk => {
  const body = syntheticPractices("ok", NOW);
  if (body.kind !== "ok") throw new Error("fixture");
  return body;
};

async function cardFor(service: string, body: PracticesResponse = scan()) {
  fetchMock.mockImplementation(() => Promise.resolve(json(200, body)));
  const w = mount(ServicePracticesCard, { props: { service } });
  mounted.push(w);
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("matching a service to a repo", () => {
  test("only the recorded compose services match, never a shared name", () => {
    const { rows } = scan();
    expect(rowForService(rows, "svc-alpha")?.repo).toBe("repo-foxtrot");
    // A repo's own name is not a record that it runs a service of that name.
    expect(rowForService(rows, "repo-foxtrot")).toBeNull();
    expect(rowForService(rows, "svc-delta")).toBeNull();
  });

  test("two repos recording one service is no confident match", () => {
    const rows = scan().rows.map((r) => ({ ...r, composeServices: ["svc-twice"] }));
    expect(rowForService(rows, "svc-twice")).toBeNull();
  });

  test("a row without the record is an unreadable answer", () => {
    const body = scan();
    const rows = body.rows.map(({ composeServices: _c, ...r }) => r);
    expect(isPractices({ ...body, rows })).toBe(false);
  });
});

describe("the Practices for this repo card", () => {
  test("an unmatched service says so in words and draws no cell or count", async () => {
    const w = await cardFor("svc-delta");
    expect(w.text()).toContain("No confident match");
    expect(w.find("li").exists()).toBe(false);
    expect(w.find(".count").exists()).toBe(false);
  });

  test("an unreadable cell is not known: never a gap, never left out of the total", async () => {
    const w = await cardFor("svc-alpha");
    expect(w.text()).toContain("repo-foxtrot");
    expect(w.text()).toContain("5 of 7 present, 1 not known");
    expect(w.find(".count").exists()).toBe(false);
    const states = w.findAll("li [data-state]").map((m) => m.attributes("data-state"));
    expect(states).toHaveLength(7);
    expect(states.filter((s) => s === "unreadable")).toHaveLength(1);
    expect(states).not.toContain("missing");
  });

  test("a fully read repo has its count, and a gap carries its evidence", async () => {
    const w = await cardFor("svc-bravo");
    expect(w.get(".count").text()).toBe("3 / 7");
    expect(w.text()).toContain("Missing");
    expect(w.text()).toContain("no file at the expected path");
  });

  test("a repo with nothing readable shows no fraction", async () => {
    const body = scan();
    for (const r of body.rows) for (const c of Object.values(r.cells)) c.state = "unreadable";
    const w = await cardFor("svc-alpha", body);
    expect(w.text()).toContain("Nothing could be read for this repo");
    expect(w.find(".count").exists()).toBe(false);
  });

  test.each(["unavailable", "not_wired"] as const)("%s draws words only", async (scenario) => {
    const w = await cardFor("svc-alpha", syntheticPractices(scenario, NOW));
    expect(w.find("li").exists()).toBe(false);
    expect(w.find(".count").exists()).toBe(false);
    expect(w.text()).toMatch(/unavailable|SATL-35/);
  });

  test("a failed latest run hides the earlier scan", async () => {
    const body = scan();
    body.scan.latestRun = "error";
    const w = await cardFor("svc-alpha", body);
    expect(w.text()).toContain("ended in an error");
    expect(w.find("li").exists()).toBe(false);
  });

  test("a stale scan keeps its cells, marked", async () => {
    const w = await cardFor("svc-alpha", syntheticPractices("stale", NOW));
    expect(w.text()).toContain("Stale scan, as of");
    expect(w.findAll("li")).toHaveLength(7);
  });

  test("a failed refresh keeps the last good cells, flagged", async () => {
    const w = await cardFor("svc-alpha");
    fetchMock.mockImplementation(() => Promise.resolve(json(503)));
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
    await toThreshold();
    expect(w.text()).toContain("it may be out of date");
    expect(w.findAll("li")).toHaveLength(7);
  });

  test("a failed refresh flags an earlier answer that drew only words", async () => {
    const w = await cardFor("svc-delta");
    fetchMock.mockImplementation(() => Promise.resolve(json(503)));
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
    await toThreshold();
    expect(w.text()).toContain("it may be out of date");
    expect(w.text()).toContain("No confident match");
  });

  test("a 403 says Access required and drops what was drawn", async () => {
    const w = await cardFor("svc-alpha");
    fetchMock.mockImplementation(() => Promise.resolve(json(403)));
    await vi.advanceTimersByTimeAsync(PRACTICES_POLL_MS);
    await flushPromises();
    expect(w.text()).toContain("Access required");
    expect(w.text()).not.toContain("repo-foxtrot");
    expect(w.find("li").exists()).toBe(false);
  });

  test("a failed first read says so", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(503)));
    const w = mount(ServicePracticesCard, { props: { service: "svc-alpha" } });
    mounted.push(w);
    await flushPromises();
    await toThreshold();
    expect(w.text()).toContain("Nothing is shown.");
    expect(w.find("li").exists()).toBe(false);
  });
});
