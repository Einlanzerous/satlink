import { flushPromises, mount } from "@vue/test-utils";
import type { AlertsResponse } from "@satlink/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ALERTS_SCENARIOS, syntheticAlerts } from "../dev/seed-alerts";
import { isAlerts } from "../src/api/alerts-shape";
import { endingMark, postMark, signalText } from "../src/lib/alerts";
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
    expect(w.findAll("[data-rule]")).toHaveLength(2);
    expect(w.get("[data-rule]").text()).toContain("3 checks in a row");
    expect(w.findAll("[data-rule]")[1]!.text()).toContain("WARN");
    // The side bar says when; where it goes and how it behaves are in the dialog.
    expect(w.get("[data-rule]").text()).not.toContain("Catenary");
    expect(w.findAll("[data-rule-detail]")).toHaveLength(2);
    expect(w.get("[data-rule-detail]").text()).toContain("Catenary, as a direct message");
    // Each cell names itself, so it is read right with the column headings hidden or drawn away.
    const labels = w.get("[data-rule-detail]").findAll(".label");
    expect(labels.map((l) => l.text())).toEqual(["When:", "Goes to:", "Behaviour:"]);
    expect(w.get("[data-detection]").text()).toContain("1 triggered");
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
    // A sent message is not a health verdict, so it never wears the green of one.
    expect(incident(w, "svc-bravo").get(".event .chip").classes()).toContain("info");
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
    expect(w.get("[data-detection]").text()).toContain("0 triggered");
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

describe("warnings (SATL-201)", () => {
  const warning = (w: Awaited<ReturnType<typeof board>>, name: string) =>
    w.get(`[data-warning='${name}']`);

  test("an open warning is its own group: outages are unchanged and the warning is not an incident", async () => {
    const w = await board(syntheticAlerts("warning", NOW));
    expect(w.findAll(".incident")).toHaveLength(3);
    expect(w.findAll(".warning").map((x) => x.attributes("data-warning"))).toEqual([
      "svc-foxtrot/drydock",
      "svc-golf/drydock",
      "svc-hotel/drydock",
    ]);
    // The open-alerts figure is the outages' only.
    expect(w.get("[data-detection]").text()).toContain("1 triggered");
    const open = warning(w, "svc-foxtrot/drydock");
    expect(open.attributes("data-state")).toBe("open");
    expect(open.text()).toContain("Warning");
    expect(open.get("[data-problems]").text()).toContain("DRYDOCK_BASE_URL is unreachable");
    expect(open.get("[data-problems]").text()).toContain("DRYDOCK_READ_TOKEN token was refused");
    expect(open.get("[data-problems]").text()).toContain("1 more not named");
    expect(open.get("[data-reading]").text()).toContain("As of");
    expect(open.get("[data-kind='detected']").text()).toContain("WARNING: svc-foxtrot is up");
  });

  test("a retired watch is not worded as a fix", async () => {
    const w = await board(syntheticAlerts("warning", NOW));
    expect(warning(w, "svc-golf/drydock").get("[data-ending]").text()).toContain("Cleared");
    const retired = warning(w, "svc-hotel/drydock").get("[data-ending]").text();
    expect(retired).toContain("Closed");
    expect(retired).toContain("nothing confirmed a fix");
    expect(retired).not.toContain("Cleared");
  });

  test("a retired watch wears a neutral Closed chip, only a fix is a green Resolved", async () => {
    const w = await board(syntheticAlerts("warning", NOW));
    const chip = (key: string) => warning(w, key).get(".top .chip");
    expect(chip("svc-golf/drydock").text()).toBe("Resolved");
    expect(chip("svc-golf/drydock").classes()).toContain("ok");
    expect(chip("svc-hotel/drydock").text()).toBe("Closed");
    expect(chip("svc-hotel/drydock").classes()).toContain("neutral");
    expect(chip("svc-hotel/drydock").classes()).not.toContain("ok");
    expect(chip("svc-hotel/drydock").classes()).toContain("status");
    expect(endingMark("retired")).toEqual({ tone: "neutral", label: "Closed" });
    expect(endingMark("fixed")).toEqual({ tone: "ok", label: "Resolved" });
  });

  test("a warning with no recent sample says so, is not fine and is not dropped", async () => {
    const w = await board(syntheticAlerts("warning_stale", NOW));
    const open = warning(w, "svc-foxtrot/drydock");
    expect(open.text()).toContain("Not confirmed");
    expect(open.get("[data-reading]").text()).toContain("Satlink has heard nothing since");
    expect(open.text()).not.toContain("Reporting fine");
  });

  test("a warning whose samples have aged out says no reading and keeps the detected problems", async () => {
    const w = await board(syntheticAlerts("warning_no_reading", NOW));
    const open = warning(w, "svc-foxtrot/drydock");
    expect(open.get("[data-reading]").text()).toContain("No reading");
    expect(open.find("[data-problems]").exists()).toBe(false);
    expect(open.get("[data-kind='detected']").text()).toContain("DRYDOCK_BASE_URL unreachable");
    expect(w.get("[data-watched]").text()).toContain("Never reported");
  });

  test("a listed feature with no warning shows its last reading; none open says so", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(w.get("[data-watched]").text()).toContain("Fine");
    expect(w.get("[data-warnings-empty]").text()).toContain("No warning is open or recorded");
  });

  test("a body whose warning contradicts itself is refused", () => {
    const ok = syntheticAlerts("warning", NOW);
    const [open, fixed] = ok.warnings.incidents;
    expect(isAlerts(ok)).toBe(true);
    expect(
      isAlerts({ ...ok, warnings: { ...ok.warnings, incidents: [{ ...open!, reading: null }] } }),
    ).toBe(false);
    expect(
      isAlerts({ ...ok, warnings: { ...ok.warnings, incidents: [{ ...fixed!, ending: null }] } }),
    ).toBe(false);
    expect(isAlerts({ ...ok, warnings: undefined })).toBe(false);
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
    expect(postMark({ kind: "posted", at }).tone).toBe("info");
    expect(postMark({ kind: "owed", failures: 0, lastFailedAt: null }).detail).toBe(
      "Not sent yet.",
    );
    expect(postMark({ kind: "owed", failures: 1, lastFailedAt: at }).detail).toContain(
      "1 try failed",
    );
    expect(postMark({ kind: "gave_up", at }).tone).toBe("bad");
  });
});

describe("the rules dialog's backdrop", () => {
  async function opened() {
    const w = await board(syntheticAlerts("configured", NOW));
    const close = vi.fn();
    (w.get("dialog").element as HTMLDialogElement).close = close;
    return { w, close };
  }

  test("a press and a release on the backdrop close it", async () => {
    const { w, close } = await opened();
    await w.get("dialog").trigger("pointerdown");
    await w.get("dialog").trigger("click");
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("a drag that starts inside the dialog and ends on the backdrop leaves it open", async () => {
    const { w, close } = await opened();
    await w.get("[data-rule-detail]").trigger("pointerdown");
    await w.get("dialog").trigger("click");
    expect(close).not.toHaveBeenCalled();
  });
});
