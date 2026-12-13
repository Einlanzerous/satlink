import { flushPromises, mount } from "@vue/test-utils";
import type { DeliveryResponse, DeliveryRow } from "@satlink/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DELIVERY_SCENARIOS, syntheticDelivery } from "../dev/seed-delivery";
import { isDelivery } from "../src/api/delivery-shape";
import DeliveryBoard from "../src/views/DeliveryBoard.vue";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const DAY = 86_400_000;
const fetchMock = vi.fn();
const mounted: Array<{ unmount(): void }> = [];

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

async function board(body: unknown, status = 200) {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
  const w = mount(DeliveryBoard);
  mounted.push(w);
  await flushPromises();
  return w;
}
type Board = Awaited<ReturnType<typeof board>>;
const text = (s: string) => s.replace(/\s+/g, " ").trim();
const tile = (w: Board, label: string) =>
  w
    .findAll(`section[aria-label='${label}'] :is(.big, .unit, .tile-note)`)
    .map((e) => e.text())
    .filter(Boolean)
    .join(" ");
const cellOf = (w: Board, service: string, col: string) =>
  w.get(`.versions tr[data-service='${service}'] [data-col='${col}']`);

/** A version cell's chip and value. */
const pairOf = (w: Board, service: string, col: string) =>
  cellOf(w, service, col)
    .findAll("span")
    .map((s) => s.text());

/** The seed with its rows replaced. */
function withRows(rows: DeliveryRow[]): DeliveryResponse {
  const body = syntheticDelivery("value", NOW);
  if (body.board.kind !== "value") throw new Error("seed");
  body.board.value.rows = rows;
  return body;
}
const deployed = (service: string, ageMs: number): DeliveryRow => ({
  service,
  prod: { kind: "state", state: "observed", version: "1.0.0" },
  dev: { kind: "state", state: "not_probed", version: null },
  drift: { kind: "not_comparable" },
  lastDeploy: { kind: "reported", at: new Date(NOW.getTime() - ageMs).toISOString() },
});

describe("Delivery board", () => {
  test("reads GET /api/delivery and draws the tiles, attention and versions", async () => {
    const w = await board(syntheticDelivery("value", NOW));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/delivery");
    expect(tile(w, "Dev ahead of prod")).toContain("3 of 4 comparable 8 services in the ledger");
    expect(tile(w, "Longest wait")).toContain("6 days svc-alpha 1.14.0 · since 6 Dec");
    expect(tile(w, "Need attention")).toContain("2 services 1 failed · 1 claimed, not confirmed");
    expect(tile(w, "Deploys reported, 24 h")).toContain(
      "4 services newest 40 min ago: svc-echo · 1 with no report",
    );
    expect(
      w
        .findAll(".attention tbody tr")
        .map((r) => r.findAll("th, td, .chip").map((c) => text(c.text()))),
    ).toEqual([
      ["svc-charlie", "prod", expect.stringContaining("says it failed."), "failed", "3 h"],
      [
        "svc-echo",
        "dev",
        expect.stringContaining("not confirmed it. It last saw 1.30.0."),
        "not confirmed",
        "40 min",
      ],
    ]);
    expect(w.text()).not.toMatch(/promotes per week|recent promotes/i);
  });

  test("an absent comparison is a dash, a measured zero is 0, and neither is the other", async () => {
    const w = await board(syntheticDelivery("value", NOW));
    expect(cellOf(w, "svc-echo", "releases").text()).toBe("0");
    expect(cellOf(w, "svc-echo", "waiting").text()).toBe("none");
    expect(cellOf(w, "svc-delta", "releases").text()).toBe("—");
    expect(cellOf(w, "svc-delta", "waiting").text()).toBe("—");
    expect(pairOf(w, "svc-delta", "dev")).toEqual(["not probed", "—"]);
    expect(pairOf(w, "svc-hotel", "dev")).toEqual(["no record", "—"]);
    expect(cellOf(w, "svc-hotel", "deploy").text()).toBe("no report");
  });

  test("the state chip is in front of the version and only an observed pair is green", async () => {
    const w = await board(syntheticDelivery("value", NOW));
    for (const td of w.findAll(".versions td[data-col='prod'], .versions td[data-col='dev']")) {
      const [first] = td.get(".pair").element.children;
      expect(first!.classList.contains("chip")).toBe(true);
    }
    for (const chip of w.findAll(".chip.ok")) expect(chip.text()).toBe("seen");
  });

  test.each([
    [30 * DAY - 1, null, "29 d ago"],
    [30 * DAY, "30 d+", "30 d ago"],
    [90 * DAY - 1, "30 d+", "89 d ago"],
    [90 * DAY, "90 d+", "90 d ago"],
  ])("a deploy %d ms old is marked %s", async (age, mark, words) => {
    const w = await board(withRows([deployed("svc-alpha", age)]));
    const td = cellOf(w, "svc-alpha", "deploy");
    const slot = td.get(".age");
    expect(slot.text()).toBe(mark ?? "");
    expect(slot.classes("amber")).toBe(mark === "30 d+");
    expect(slot.classes("red")).toBe(mark === "90 d+");
    // The slot is there either way, in front of the age, so the column lines up.
    expect(td.get(".pair").element.firstElementChild).toBe(slot.element);
    expect(td.get(".mono").text()).toBe(words);
  });

  test("with no report anywhere the deploy tile says so instead of 0", async () => {
    const row = { ...deployed("svc-alpha", 0), lastDeploy: { kind: "none" } as const };
    const w = await board(withRows([row]));
    expect(tile(w, "Deploys reported, 24 h")).toContain("not known");
    expect(tile(w, "Deploys reported, 24 h")).not.toMatch(/\b0\b/);
  });

  test("a wait that reaches no known start says at least", async () => {
    const body = syntheticDelivery("value", NOW);
    if (body.board.kind !== "value") throw new Error("seed");
    body.board.value.attention[0]!.since = {
      at: new Date(NOW.getTime() - 30 * DAY).toISOString(),
      exact: false,
    };
    const w = await board(body);
    expect(w.findAll(".attention tbody tr")[0]!.text()).toContain("at least 30 d");
  });

  test("nothing to attend to is said in a sentence, with a measured 0", async () => {
    const w = await board(syntheticDelivery("quiet", NOW));
    expect(w.find(".attention table").exists()).toBe(false);
    expect(w.get(".attention").text()).toContain("Nothing is failed");
    expect(tile(w, "Need attention")).toContain("0 services");
  });

  test.each([
    ["unavailable", "Unavailable"],
    ["not_wired", "Not wired"],
  ] as const)("%s draws words, no tile, no table and no 0", async (scenario, label) => {
    const w = await board(syntheticDelivery(scenario, NOW));
    expect(w.text()).toContain(label);
    expect(w.find("table").exists()).toBe(false);
    expect(w.find("section[aria-label='Dev ahead of prod']").exists()).toBe(false);
  });

  test("stale figures are kept and marked", async () => {
    const w = await board(syntheticDelivery("stale", NOW));
    expect(w.get(".stale-mark").text()).toMatch(/^stale, as of /);
    expect(w.find("table").exists()).toBe(true);
  });

  test("a 403 draws Access required and no data", async () => {
    const w = await board({}, 403);
    expect(w.text()).toContain("Access required");
    expect(w.find("table").exists()).toBe(false);
  });

  test("the boundary check accepts every seed and refuses a body the board would misdraw", () => {
    for (const s of DELIVERY_SCENARIOS) expect(isDelivery(syntheticDelivery(s, NOW))).toBe(true);
    const breaks: Array<(row: DeliveryRow) => unknown> = [
      (r) => ({ ...r, prod: { kind: "state", state: "healthy", version: null } }),
      (r) => ({ ...r, drift: { kind: "ahead", releases: null, since: null } }),
      (r) => ({ ...r, lastDeploy: { kind: "reported", at: "soon" } }),
      (r) => ({ ...r, dev: undefined }),
    ];
    for (const change of breaks) {
      const row = change(deployed("svc-alpha", DAY)) as DeliveryRow;
      expect(isDelivery(withRows([row]))).toBe(false);
    }
  });
});
