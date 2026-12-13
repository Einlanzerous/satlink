import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EVALS_SCENARIOS, syntheticEvals, type EvalsScenario } from "../dev/seed";
import { isEvals } from "../src/api/evals-shape";
import { harnessText } from "../src/lib/evals";
import EvalsBoard from "../src/views/EvalsBoard.vue";

const NOW = new Date("2026-12-06T16:30:00.000Z");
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
  const w = mount(EvalsBoard, { global: { stubs: { RouterLink: RouterLinkStub } } });
  mounted.push(w);
  await flushPromises();
  return w;
}
const scenario = (s: EvalsScenario) => board(syntheticEvals(s, NOW));
type Board = Awaited<ReturnType<typeof board>>;
/** A row's data cells, 7 days then 30 days. */
const row = (w: Board, name: string) =>
  w.findAll(`tr[data-row='${name}'] td`).map((c) => c.text().replace(/\s+/g, " "));

describe("Evals board", () => {
  test("reads GET /api/evals and draws both windows, each percentage beside its count", async () => {
    const w = await scenario("value");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/evals");
    expect(row(w, "prs")).toEqual(["21", "88"]);
    expect(row(w, "firstPassConverged")).toEqual([
      "48%10 of 21",
      expect.stringMatching(/%.+ of 88$/),
    ]);
    expect(row(w, "exhausted")).toEqual(["5%1 of 21", expect.stringMatching(/%.+ of 88$/)]);
    expect(row(w, "p50")).toEqual(["384 k", "402 k"]);
    expect(row(w, "p90")).toContain("1.7 M");
    expect(row(w, "unattributed")).toEqual(expect.arrayContaining(["41236 k tokens"]));
    expect(
      w.findAll(".passes tbody tr").map((r) => r.findAll(".cell").map((c) => c.text())),
    ).toEqual([
      ["11", "5", "3", "1", "1"],
      ["46", "22", "11", "5", "4"],
    ]);
    expect(w.get("tr[data-row='p50'] th").text()).toContain("Attributed rows only");
    expect(w.text()).toContain("This is not a catch rate");
  });

  test("every other harness is not wired, with what would wire it and no number", async () => {
    const w = await scenario("value");
    const cards = w.findAll(".harness");
    expect(cards.map((c) => c.get("h2").text())).toEqual([
      "Plan reviewer",
      "Post-deploy verifier",
      "dispatch-agent",
      "Eidolon suite",
    ]);
    for (const c of cards) {
      expect(c.get(".chip").text()).toBe("Not wired");
      expect(c.text().replace(/SATL-\d+/g, "")).not.toMatch(/\d/);
    }
    expect(cards[0]!.text()).toContain("Wired by SATL-38");
    expect(cards[1]!.text()).toContain("no verifications recorded yet");
    expect(cards[2]!.text()).toContain("No ticket yet");
  });

  test("no control runs, compares or asks, and no bakeoff or model is drawn", async () => {
    const w = await scenario("value");
    const controls = w.findAll("button, a, [role=button], input[type=button], input[type=submit]");
    for (const c of controls) {
      const name = `${c.attributes("aria-label") ?? ""} ${c.text()} ${c.attributes("value") ?? ""}`;
      expect(name).not.toMatch(/run|compare|ask/i);
    }
    expect(w.text()).not.toMatch(/bakeoff|qwen|gemma|muse|70B|tok\/s/i);
  });

  test("too few PRs and no PRs state counts in words, never a percentage", async () => {
    const few = await scenario("few");
    expect(row(few, "exhausted")).toContain("1 of 3, too few for a percentage");
    expect(few.get(".reviewer").text()).not.toContain("%");
    const empty = await scenario("empty");
    expect(row(empty, "exhausted")).toEqual(["no PRs in window", "no PRs in window"]);
    expect(row(empty, "p50")).toEqual(["no PRs", "no PRs"]);
    expect(empty.get(".reviewer").text()).not.toContain("%");
  });

  test("an unavailable or unwired reviewer draws no figure; stale says as of when", async () => {
    const gone = await scenario("unavailable");
    expect(gone.find("table").exists()).toBe(false);
    expect(gone.get(".reviewer").text()).toContain("cannot see the whole estate");
    expect(gone.get(".reviewer").text()).toContain("Last good");
    const unwired = await scenario("not_wired");
    expect(unwired.find("table").exists()).toBe(false);
    expect(unwired.get(".reviewer").text()).toContain("Wired by SWY-602");
    const stale = await scenario("stale");
    expect(stale.get(".reviewer").text()).toContain("stale, as of");
    expect(stale.find("table").exists()).toBe(true);
  });

  test("a 403 draws Access required and no data", async () => {
    const w = await board({}, 403);
    expect(w.text()).toContain("Access required");
    expect(w.find("table").exists()).toBe(false);
    expect(w.text()).not.toContain("Plan reviewer");
  });

  test("a body that is not the contract is not drawn", async () => {
    const bad = syntheticEvals("value", NOW) as unknown as { cards: Array<{ reading: unknown }> };
    bad.cards[1]!.reading = { kind: "value", value: 86 };
    const w = await board(bad);
    expect(w.text()).not.toContain("Plan reviewer");
    for (const s of EVALS_SCENARIOS) expect(isEvals(syntheticEvals(s, NOW))).toBe(true);
    expect(isEvals({ cards: [] })).toBe(false);
  });

  test("a harness with a ticket names it, one without says so", () => {
    expect(harnessText({ kind: "not_wired", ticket: "SATL-38", note: "n." }).detail).toBe(
      "n. Wired by SATL-38.",
    );
    expect(harnessText({ kind: "not_wired", ticket: null, note: "n." }).detail).toBe(
      "n. No ticket yet.",
    );
  });
});
