import { flushPromises, mount } from "@vue/test-utils";
import type { AlertsResponse } from "@satlink/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ALERTS_SCENARIOS, syntheticAlerts } from "../dev/seed-alerts";
import { isAlerts } from "../src/api/alerts-shape";
import { postMark, signalText } from "../src/lib/alerts";
import AlertsBoard from "../src/views/AlertsBoard.vue";

const NOW = new Date("2026-12-12T12:00:00.000Z");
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
  const w = mount(AlertsBoard);
  mounted.push(w);
  await flushPromises();
  return w;
}
const channel = (w: Awaited<ReturnType<typeof board>>, id: string) =>
  w.get(`[data-channel='${id}']`).text().replace(/\s+/g, " ");
const incident = (w: Awaited<ReturnType<typeof board>>, subject: string) =>
  w.get(`[data-subject='${subject}']`);

describe("Alerts board", () => {
  test("reads GET /api/alerts and draws the channels, the rule and the incidents", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/alerts");
    expect(w.findAll("[data-channel]").map((c) => c.attributes("data-channel"))).toEqual([
      "catenary",
      "direct-push",
      "switchyard",
      "heartbeat",
    ]);
    // Configured, with one message waiting: said as Behind, with the last post.
    expect(channel(w, "catenary")).toContain("Catenary direct message");
    expect(channel(w, "catenary")).toContain("Behind");
    expect(channel(w, "catenary")).toContain("1 message is waiting to be delivered");
    expect(channel(w, "catenary")).toContain("last post:");
    // Everything the design shows that is not built is said not wired, with its ticket.
    for (const id of ["direct-push", "switchyard", "heartbeat"]) {
      expect(channel(w, id)).toContain("Not wired");
      expect(channel(w, id)).toMatch(/wired by SATL-\d+/);
    }
    expect(w.findAll("[data-rule]")).toHaveLength(1);
    expect(w.get("[data-rule]").text()).toContain("3 checks in a row");
    expect(w.get("[data-detection]").text()).toContain("1 open");
  });

  test("an open incident leads, and each message says what became of it", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(w.findAll(".incident").map((i) => i.attributes("data-subject"))).toEqual([
      "svc-bravo",
      "svc-delta",
      "svc-echo",
    ]);
    expect(incident(w, "svc-bravo").attributes("data-state")).toBe("open");
    expect(incident(w, "svc-bravo").text()).toContain("Posted");
    // A recovery still being retried, never drawn as delivered.
    const delta = incident(w, "svc-delta");
    expect(delta.get("[data-kind='resolved']").text()).toContain("Not delivered");
    expect(delta.get("[data-kind='resolved']").text()).toContain("3 tries failed");
    // A post given up on is never shown as sent.
    const echo = incident(w, "svc-echo");
    expect(echo.get("[data-kind='detected']").text()).toContain("Never delivered");
    expect(echo.get("[data-kind='resolved']").text()).toContain("Posted");
  });

  test("not configured: said in words, incidents still listed, nothing claimed sent", async () => {
    const w = await board(syntheticAlerts("not_configured", NOW));
    expect(channel(w, "catenary")).toContain("Not configured");
    expect(channel(w, "catenary")).toContain("no messages sent");
    expect(channel(w, "catenary")).not.toContain("last post");
    expect(w.findAll(".incident")).toHaveLength(3);
    // Nothing is claimed sent: no event carries a Posted mark.
    expect(w.findAll(".event").some((e) => e.text().includes("Posted"))).toBe(false);
    expect(w.text()).toContain("Not sent yet.");
  });

  test("empty: no incident says so, and the evaluator's 0 is a measurement", async () => {
    const w = await board(syntheticAlerts("empty", NOW));
    expect(w.get("[data-empty]").text()).toContain("No incident has been recorded");
    expect(w.get("[data-detection]").text()).toContain("0 open");
    // A channel that never posted says so instead of showing a date.
    expect(channel(w, "catenary")).toContain("no post has got through yet");
  });

  test("detection stopped: no count, and the list is warned about", async () => {
    const w = await board(syntheticAlerts("detection_stopped", NOW));
    expect(w.get("[data-detection]").text()).not.toMatch(/\d+ open/);
    expect(w.get("[data-detection]").text()).toContain("Unavailable");
    expect(w.get("[role='note']").text()).toContain("may be out of date");
  });

  test("a signal this build does not know is said in words, never a crash", async () => {
    const w = await board(syntheticAlerts("unknown_signal", NOW));
    expect(incident(w, "svc-bravo").text()).toContain(
      'a signal this build does not know ("from-a-newer-server")',
    );
  });

  test("a failed first read draws no channel and no incident, only the wait", async () => {
    // The flagged wording and the retry schedule are proved for every board in
    // connection-boards.test.ts; here, that nothing is invented meanwhile.
    const w = await board({ error: "alerts unavailable" }, 503);
    expect(w.find(".incident").exists()).toBe(false);
    expect(w.find("[data-channel]").exists()).toBe(false);
    expect(w.text()).not.toMatch(/\d+ open/);
  });

  test("a 403 is Access required at once, never data", async () => {
    const w = await board({ error: "forbidden" }, 403);
    expect(w.text()).toContain("Access required");
    expect(w.find("[data-channel]").exists()).toBe(false);
  });

  test("more incidents than the page holds is said", async () => {
    const body: AlertsResponse = { ...syntheticAlerts("configured", NOW), moreIncidents: true };
    const w = await board(body);
    expect(w.get("[data-more]").text()).toContain("Older incidents exist");
  });

  test("a body that is not the contract is refused at the boundary", async () => {
    const bad = syntheticAlerts("configured", NOW) as unknown as Record<string, unknown>;
    expect(isAlerts(bad)).toBe(true);
    expect(isAlerts({ ...bad, incidents: [{ id: "x" }] })).toBe(false);
    expect(isAlerts({ ...bad, evaluator: { kind: "value", value: { open: "1" } } })).toBe(false);
    // An open incident that has an end contradicts itself.
    const inc = syntheticAlerts("configured", NOW).incidents[0]!;
    expect(isAlerts({ ...bad, incidents: [{ ...inc, resolvedAt: NOW.toISOString() }] })).toBe(
      false,
    );
    const w = await board({ ...bad, incidents: [{ id: "x" }] });
    expect(w.find(".incident").exists()).toBe(false);
  });
});

describe("the words", () => {
  test("every scenario of the seed is a body the board accepts", () => {
    for (const s of ALERTS_SCENARIOS) expect(isAlerts(syntheticAlerts(s, NOW))).toBe(true);
  });

  test("each known signal has its own words and an unknown one is named, bounded", () => {
    for (const s of ["probe", "reach", "container", "state", "migrated"]) {
      expect(signalText(s)).not.toContain("does not know");
    }
    expect(signalText("x".repeat(100))).toContain(`"${"x".repeat(32)}…"`);
    expect(signalText("toString")).toContain("does not know");
  });

  test("each post state has its own mark", () => {
    const at = NOW.toISOString();
    expect(postMark({ kind: "posted", at }).tone).toBe("ok");
    expect(postMark({ kind: "owed", failures: 0, lastFailedAt: null }).detail).toBe(
      "Not sent yet.",
    );
    expect(postMark({ kind: "owed", failures: 1, lastFailedAt: at }).detail).toContain(
      "1 try failed",
    );
    expect(postMark({ kind: "gave_up", at }).tone).toBe("bad");
  });
});
