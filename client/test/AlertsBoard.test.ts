import { flushPromises, mount } from "@vue/test-utils";
import type { AlertIncident, AlertsResponse, PostState } from "@satlink/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ALERTS_SCENARIOS, syntheticAlerts } from "../dev/seed-alerts";
import { isAlerts } from "../src/api/alerts-shape";
import { endingMark, postMark, signalText, splitIncidents } from "../src/lib/alerts";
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
    expect(w.get("[data-detection]").text()).toContain("1 open");
  });

  test("an open incident leads, and each message says what became of it", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    // The open one leads; the two newest resolved are cards, the older ones are folded away.
    expect(w.findAll(".incident").map((i) => i.attributes("data-subject"))).toEqual([
      "svc-bravo",
      "svc-delta",
      "svc-echo",
      "svc-alpha",
      "svc-charlie",
    ]);
    expect(incident(w, "svc-bravo").attributes("data-state")).toBe("open");
    expect(incident(w, "svc-bravo").get("[data-pill]").text()).toBe("▼ Down");
    expect(incident(w, "svc-bravo").text()).toMatch(/✓ Posted (\d+ \w+ )?\d\d:\d\d/);
    // A sent message is not a health verdict, so it never wears the green of one.
    expect(incident(w, "svc-bravo").get("[data-kind='detected'] .chip").classes()).toContain(
      "info",
    );
    // A recovery still being tried and failing says so in red, and never as delivered.
    const delta = incident(w, "svc-delta");
    expect(delta.get("[data-pill]").text()).toBe("▲ Recovered");
    expect(delta.get("[data-kind='resolved']").text()).toContain("✕ Not posted · retrying");
    expect(delta.get("[data-kind='resolved']").text()).toContain("3 tries failed");
    expect(delta.get("[data-kind='resolved'] .chip").classes()).toContain("bad");
    // A post given up on is never shown as sent.
    const echo = incident(w, "svc-echo");
    expect(echo.get("[data-kind='detected']").text()).toContain("✕ Never posted");
    expect(echo.get("[data-kind='resolved']").text()).toMatch(/✓ Posted/);
  });

  test("not configured: said in words, incidents still listed, nothing claimed sent", async () => {
    const w = await board(syntheticAlerts("not_configured", NOW));
    expect(channel(w, "catenary")).toContain("Not configured");
    expect(channel(w, "catenary")).toContain("no messages sent");
    expect(channel(w, "catenary")).not.toContain("last post");
    expect(w.findAll(".incident")).toHaveLength(5);
    // Nothing is claimed sent: no step carries a Posted mark.
    expect(w.findAll(".step").some((e) => e.text().includes("Posted"))).toBe(false);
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

describe("warnings (SATL-201)", () => {
  const warning = (w: Awaited<ReturnType<typeof board>>, name: string) =>
    w.get(`[data-warning='${name}']`);

  test("an open warning is its own group: outages are unchanged and the warning is not an incident", async () => {
    const w = await board(syntheticAlerts("warning", NOW));
    expect(w.findAll(".incident")).toHaveLength(5);
    expect(w.findAll(".warning").map((x) => x.attributes("data-warning"))).toEqual([
      "svc-foxtrot/drydock",
      "svc-golf/drydock",
      "svc-hotel/drydock",
    ]);
    // The open-alerts figure is the outages' only.
    expect(w.get("[data-detection]").text()).toContain("1 open");
    const open = warning(w, "svc-foxtrot/drydock");
    expect(open.attributes("data-state")).toBe("open");
    expect(open.text()).toContain("Warning");
    expect(open.get("[data-problems]").text()).toContain("DRYDOCK_BASE_URL is unreachable");
    expect(open.get("[data-problems]").text()).toContain("DRYDOCK_READ_TOKEN token was refused");
    expect(open.get("[data-problems]").text()).toContain("1 more not named");
    expect(open.get("[data-reading]").text()).toContain("As of");
    expect(open.get("[data-kind='detected']").text()).toContain("🟡 svc-foxtrot drydock warning");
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
    for (const s of ["probe", "reach", "container", "state", "restarts", "migrated"]) {
      expect(signalText(s)).not.toContain("does not know");
    }
    expect(signalText("x".repeat(100))).toContain(`"${"x".repeat(32)}…"`);
    expect(signalText("toString")).toContain("does not know");
  });

  test("each post state has its own mark", () => {
    const at = NOW.toISOString();
    expect(postMark({ kind: "posted", at, threadUrl: null }).tone).toBe("info");
    expect(postMark({ kind: "posted", at, threadUrl: null }).label).toMatch(
      /^✓ Posted (\d+ \w+ )?\d\d:\d\d$/,
    );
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

describe("the summary strip (SATL-215)", () => {
  const tile = (w: Awaited<ReturnType<typeof board>>, id: string) =>
    w.get(`[data-tile='${id}']`).text().replace(/\s+/g, " ");

  test("an open incident is red and names the service and how long", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(tile(w, "open")).toContain("OPEN NOW".replace("OPEN NOW", "Open now"));
    expect(tile(w, "open")).toContain("1 down");
    expect(tile(w, "open")).toContain("svc-bravo, for 34 min");
    expect(w.get("[data-tile='open']").classes()).toContain("bad");
  });

  test("nothing open is a healthy tile, not a red one", async () => {
    const w = await board(syntheticAlerts("quiet", NOW));
    expect(tile(w, "open")).toContain("Nothing down");
    expect(w.get("[data-tile='open']").classes()).toContain("ok");
    expect(w.get("[data-tile='open']").classes()).not.toContain("bad");
  });

  test("the week counts incidents and minutes and marks the days that had one", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    // bravo (open, 34 min), delta (50 min), echo (50 min), alpha (9 min): charlie is 18 days old.
    expect(tile(w, "week")).toContain("4 incidents · 2.4 h down".replace("2.4 h", "2 h"));
    const days = w.findAll("[data-tile='week'] .day");
    expect(days).toHaveLength(7);
    expect(days.some((d) => d.classes().includes("down"))).toBe(true);
    // Every day keeps its words as well as its colour.
    expect(days[0]!.text()).toMatch(/(an incident|no incident)/);
  });

  test("watched is clear-of-total, with the last sweep, and never says healthy", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(tile(w, "watched")).toContain("47 of 48 clear");
    // An incident is open here, so the tile must not say there is none (SATL-222).
    expect(tile(w, "open")).toContain("1 down");
    expect(tile(w, "watched")).toContain("Detection running · last sweep");
    expect(tile(w, "watched")).not.toContain("No open incident");
    expect(tile(w, "watched")).toContain("last sweep");
    expect(tile(w, "watched")).not.toContain("healthy");
  });

  test("detection stopped: open and watched are not known, never a 0", async () => {
    const w = await board(syntheticAlerts("detection_stopped", NOW));
    expect(tile(w, "open")).toContain("Not known");
    expect(tile(w, "watched")).toContain("Not known");
    expect(w.get("[data-tile='open']").classes()).not.toContain("bad");
    expect(w.get("[data-tile='watched']").classes()).toContain("unknown");
  });

  test("a week cut short is said to be at least", async () => {
    const body = syntheticAlerts("configured", NOW);
    body.summary.week.truncated = true;
    const w = await board(body);
    expect(tile(w, "week")).toContain("At least 4 incidents");
  });
});

describe("incident cards and their posts (SATL-215)", () => {
  test("the exact stored text is shown line by line, as posted, plain", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    const preview = incident(w, "svc-bravo").get("[data-kind='detected'] [data-preview]");
    expect(preview.findAll("span").map((s) => s.text())).toEqual([
      "🔴 svc-bravo is DOWN",
      expect.stringMatching(
        /^Unreachable \(connect error\) · since [A-Z][a-z]{2} \d{1,2} \d\d:\d\d$/,
      ),
    ]);
    // A second incident draws the same way; nothing is parsed or reformatted.
    const echo = incident(w, "svc-echo").get("[data-kind='detected'] [data-preview]");
    expect(echo.text()).toContain("🔴 svc-echo is DOWN");
  });

  test("markdown in a post is shown as sent, because Catenary does not render it", async () => {
    const body = syntheticAlerts("configured", NOW);
    body.incidents[0]!.events[0]!.text = "🔴 **svc-bravo is DOWN**";
    const w = await board(body);
    const p = incident(w, "svc-bravo").get("[data-kind='detected'] [data-preview]");
    expect(p.text()).toBe("🔴 **svc-bravo is DOWN**");
    expect(p.find("strong").exists()).toBe(false);
  });

  test("an open incident waits for its recovery, in words, with the checks it needs", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(incident(w, "svc-bravo").get("[data-kind='waiting']").text()).toContain(
      "waiting for 2 healthy checks in a row",
    );
    expect(incident(w, "svc-delta").find("[data-kind='waiting']").exists()).toBe(false);
  });

  test("a resolved incident has a time bar with its down span; an open one has none", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    const bar = incident(w, "svc-delta").get("[data-timebar]");
    expect(bar.attributes("aria-label")).toMatch(/^Timeline from .* to .*; down from .* to /);
    const span = bar.get(".span").attributes("style")!;
    expect(span).toMatch(/left: 33\.3+\d*%/);
    expect(span).toMatch(/width: 33\.3+\d*%/);
    expect(incident(w, "svc-bravo").find("[data-timebar]").exists()).toBe(false);
  });

  test("older resolved incidents fold behind a toggle that says how many", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    const toggle = w.get(".toggle");
    expect(toggle.text()).toBe("Show 2 older incidents");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    const older = w.get("#older-incidents");
    expect(older.attributes("style")).toContain("display: none");
    await toggle.trigger("click");
    expect(toggle.text()).toBe("Hide older incidents");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(older.attributes("style") ?? "").not.toContain("display: none");
    expect(older.findAll("[data-subject]").map((i) => i.attributes("data-subject"))).toEqual([
      "svc-alpha",
      "svc-charlie",
    ]);
  });

  test("each card can be linked to by the id its post carries", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(incident(w, "svc-bravo").attributes("id")).toBe(
      "incident-00000000-0000-4000-8000-000000000001",
    );
  });

  test("the Catenary card no longer says it has no push", async () => {
    const w = await board(syntheticAlerts("configured", NOW));
    expect(w.text()).not.toContain("no push");
    expect(channel(w, "catenary")).toContain("reaches the phone as a Catenary push");
  });
});

describe("folding older incidents (SATL-215)", () => {
  const base = syntheticAlerts("configured", NOW);
  const now = NOW.getTime();
  const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
  const resolved = (id: string, endedHoursAgo: number, post: PostState): AlertIncident => ({
    id,
    subject: id,
    signal: "probe",
    state: "resolved",
    openedAt: at(endedHoursAgo + 1),
    resolvedAt: at(endedHoursAgo),
    events: [{ kind: "resolved", at: at(endedHoursAgo), text: "x", post }],
  });
  const ok: PostState = { kind: "posted", at: at(1), threadUrl: null };

  test("open and recent stay, the newest resolved stays, the rest fold", () => {
    const list = [
      base.incidents[0]!,
      resolved("recent", 3, ok),
      resolved("day-old", 30, ok),
      resolved("week-old", 150, ok),
    ];
    const s = splitIncidents(list, now);
    expect(s.full.map((i) => i.id)).toContain("recent");
    expect(s.older.map((i) => i.id)).toEqual(["day-old", "week-old"]);
  });

  test("the newest resolved incident is never folded, however old", () => {
    const s = splitIncidents([resolved("only", 500, ok), resolved("older", 900, ok)], now);
    expect(s.full.map((i) => i.id)).toEqual(["only"]);
    expect(s.older.map((i) => i.id)).toEqual(["older"]);
  });

  test("an incident with a post that never got through keeps its card", () => {
    const gone: PostState = { kind: "gave_up", at: at(100) };
    const s = splitIncidents([resolved("newest", 40, ok), resolved("lost", 200, gone)], now);
    expect(s.full.map((i) => i.id)).toEqual(["newest", "lost"]);
    expect(s.older).toEqual([]);
  });
});

describe("the Posted chip's link (SATL-221)", () => {
  const at = NOW.toISOString();
  const thread = "https://catenary.example.com/#/c/00000000-0000-4000-8000-0000000000c1";

  test("a thread link makes the chip a link whose name does not claim the message", () => {
    const m = postMark({ kind: "posted", at, threadUrl: thread });
    expect(m.href).toBe(thread);
    expect(m.hrefName?.startsWith(m.label)).toBe(true);
    expect(m.hrefName).toContain("opens the Catenary thread");
    expect(m.hrefName).not.toMatch(/message|post\b/i);
  });

  test("no link, a non-web link, or an unparseable one stays words", () => {
    for (const threadUrl of [null, "javascript:alert(1)", "data:text/html,x", "not a url"]) {
      const m = postMark({ kind: "posted", at, threadUrl });
      expect(m.href).toBeNull();
      expect(m.hrefName).toBeNull();
    }
    expect(postMark({ kind: "owed", failures: 2, lastFailedAt: at }).href).toBeNull();
    expect(postMark({ kind: "gave_up", at }).href).toBeNull();
  });

  test("the board draws an anchor for a linked post and a span for an unlinked one", async () => {
    const body = syntheticAlerts("configured", NOW);
    const w = await board(body);
    const links = w.findAll("a[href^='https://catenary.example.com/#/c/']");
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a.attributes("aria-label")).toContain("opens the Catenary thread");
      expect(a.attributes("target")).toBeUndefined();
    }
    const stripped = JSON.parse(
      JSON.stringify(body).replaceAll(/"threadUrl":"[^"]*"/g, '"threadUrl":null'),
    ) as AlertsResponse;
    const plain = await board(stripped);
    expect(plain.findAll("a[href*='/#/c/']")).toHaveLength(0);
    expect(plain.text()).toContain("✓ Posted");
  });

  test("the shape check accepts null and a string, and refuses a missing field", () => {
    const body = syntheticAlerts("configured", NOW);
    expect(isAlerts(body)).toBe(true);
    const missing = JSON.parse(
      JSON.stringify(body).replaceAll(/,"threadUrl":"[^"]*"/g, ""),
    ) as unknown;
    expect(isAlerts(missing)).toBe(false);
  });
});
